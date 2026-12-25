// Hook defensive fail-safe tests (#162).
//
// All .mjs hooks must exit 0 on a runtime error so the
// Claude Code session is not affected.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = resolve(__dirname, "../.claude/hooks");
const MARKER = "Badi v1.27+ defensive fail-safe (#162)";

const SCRATCH = mkdtempSync(join(tmpdir(), "badi-failsafe-"));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

function which(name) {
	for (const dir of (process.env.PATH || "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, name);
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			// keep looking
		}
	}
	return null;
}

// The only program a hook under test can start: git, which the hooks use to
// find the project root. No scheduler and no package manager is reachable. A
// link to git cannot be made on Windows, which keeps its PATH.
const POSIX = process.platform !== "win32";
const BIN = join(SCRATCH, "bin");
mkdirSync(BIN);
if (POSIX) {
	const git = which("git");
	if (git) symlinkSync(git, join(BIN, "git"));
}

/** The environment of every hook run: nothing of the developer's is in reach. */
function hookEnv(extra = {}) {
	const env = { ...process.env };
	let inherited = "";
	for (const key of Object.keys(env)) {
		if (key.toLowerCase() === "path") {
			// Windows keeps its own spelling of the name; leave one PATH only.
			inherited = env[key];
			delete env[key];
		} else if (key.startsWith("GIT_")) {
			// Set when the tests are started from a git hook. GIT_DIR would send
			// every `git rev-parse` of a hook to the repository the tests run in.
			delete env[key];
		}
	}
	return Object.assign(env, {
		HOME: join(SCRATCH, "home"),
		USERPROFILE: join(SCRATCH, "home"),
		XDG_CONFIG_HOME: join(SCRATCH, "xdg"),
		BADI_STATE_HOME: join(SCRATCH, "state"),
		PATH: POSIX ? BIN : inherited,
		...extra,
	});
}

// The working directory of every hook run: a project of its own. Run in the
// repository, the hooks wrote into its .claude, and dependency-audit sent its
// lockfile to the registry.
const PROJECT = join(SCRATCH, "project");
mkdirSync(PROJECT);
const init = spawnSync("git", ["init", "-q"], {
	cwd: PROJECT,
	env: hookEnv(),
	encoding: "utf-8",
});
if (init.error?.code !== "ENOENT" && !existsSync(join(PROJECT, ".git"))) {
	throw new Error(`git init failed in ${PROJECT}: ${init.stderr}`);
}
if (POSIX) {
	// Takes dependency-audit up to the point where it looks for npm, which is
	// not on PATH here. Not on Windows, where PATH cannot be sealed: without a
	// lockfile that hook exits at once.
	writeFileSync(join(PROJECT, "package.json"), '{"name":"fixture"}\n');
	writeFileSync(join(PROJECT, "package-lock.json"), "{}\n");
}

function listHooks() {
	return readdirSync(HOOKS_DIR)
		.filter((f) => f.endsWith(".mjs") && f !== "_util.mjs")
		.map((f) => join(HOOKS_DIR, f));
}

function runHook(hookPath, stdin = "", env = {}) {
	return spawnSync(process.execPath, [hookPath], {
		input: stdin,
		encoding: "utf-8",
		timeout: 5000,
		cwd: PROJECT,
		env: hookEnv(env),
	});
}

describe("hooks fail-safe header (#162)", () => {
	const hooks = listHooks();

	it("should find 14 .mjs hooks", () => {
		assert.equal(hooks.length, 14, `Expected 14, found ${hooks.length}`);
	});

	for (const hookPath of hooks) {
		const name = hookPath.split("/").pop();
		it(`${name} contains marker`, () => {
			const content = readFileSync(hookPath, "utf-8");
			assert.ok(
				content.includes(MARKER),
				`${name} does not contain "${MARKER}"`,
			);
		});
	}
});

describe("hooks runtime resilience (#162)", () => {
	const hooks = listHooks();

	for (const hookPath of hooks) {
		const name = hookPath.split("/").pop();
		it(`${name} exit 0 on empty stdin`, () => {
			const r = runHook(hookPath, "");
			assert.equal(
				r.status,
				0,
				`${name} exit ${r.status}, stderr: ${r.stderr}`,
			);
		});

		it(`${name} exit 0 on malformed JSON stdin`, () => {
			const r = runHook(hookPath, "{not valid json}");
			assert.equal(
				r.status,
				0,
				`${name} exit ${r.status}, stderr: ${r.stderr}`,
			);
		});

		it(`${name} exit 0 with minimal valid JSON`, () => {
			const r = runHook(
				hookPath,
				JSON.stringify({
					session_id: "test",
					transcript_path: "/tmp/x.jsonl",
					tool_name: "Bash",
					tool_input: { command: "ls" },
					prompt: "test prompt",
				}),
			);
			assert.equal(
				r.status,
				0,
				`${name} exit ${r.status}, stderr: ${r.stderr}`,
			);
		});
	}

	it("dependency-audit runs against the throwaway project and starts no package manager", {
		skip: !POSIX,
	}, () => {
		// No cache entry from the runs above, which would end the hook early.
		const env = { XDG_CONFIG_HOME: join(SCRATCH, "xdg-audit") };
		const r = runHook(join(HOOKS_DIR, "dependency-audit.mjs"), "", env);

		assert.equal(r.status, 0, r.stderr);
		assert.match(
			readFileSync(
				join(PROJECT, ".claude", "logs", "dependency-audit.md"),
				"utf-8",
			),
			/not run: npm was not found on PATH\n$/,
		);
		assert.ok(
			existsSync(join(env.XDG_CONFIG_HOME, "badi", "dep-audit-cache.json")),
		);
	});
});
