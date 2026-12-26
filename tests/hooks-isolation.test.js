// Hook terminal-isolation tests (v1.31.0).
//
// Anthropic Claude Code 2.1.139 (11 May 2026) started running hooks without
// terminal access. This test:
//  1. Passes if the hook writes only one-line JSON to stdout (or stays empty).
//  2. Plain text (non-JSON) stdout = protocol violation = fail.
//  3. Checks for the absence of ANSI escape sequences (terminal manipulation danger).
//  4. Stderr must be empty by default (BADI_HOOK_DEBUG opt-in).
//
// Kept together with docs/hooks/isolation-audit.md.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	auditNotRunText,
	auditTarget,
	expandWorkspaceDirs,
	parseAuditCounts,
	prepareAuditDir,
	runIsolatedAudit,
} from "../.claude/hooks/_util.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = resolve(__dirname, "../.claude/hooks");
const POSIX = process.platform !== "win32";

// Scratch home and config for every hook started from this file. Without it
// a hook writes to the developer's real config directory.
const SANDBOX = mkdtempSync(join(tmpdir(), "badi-hooks-iso-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

// Some of the functions under test are called in this process as well.
Object.assign(process.env, {
	HOME: join(SANDBOX, "home"),
	USERPROFILE: join(SANDBOX, "home"),
	XDG_CONFIG_HOME: join(SANDBOX, "xdg"),
	BADI_STATE_HOME: join(SANDBOX, "state"),
});

// The few programs the hooks and the stand-ins below call, and nothing else:
// no real package manager or scheduler can be reached through this PATH.
const SAFE_BIN = join(SANDBOX, "bin");
mkdirSync(SAFE_BIN);
if (POSIX) {
	const dirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
	for (const name of [
		"git",
		"sh",
		"cat",
		"cp",
		"find",
		"sleep",
		"sort",
		"tr",
	]) {
		const dir = dirs.find((d) => existsSync(join(d, name)));
		if (dir) symlinkSync(join(dir, name), join(SAFE_BIN, name));
	}
}
const SAFE_PATH = POSIX ? SAFE_BIN : process.env.PATH;

function sandboxEnv(extra = {}) {
	return {
		...process.env,
		PATH: SAFE_PATH,
		BADI_NO_UPDATE_NOTIFIER: "1",
		BADI_TELEMETRY: "off",
		...extra,
	};
}

// Where the dependency audit runs in the generic checks below: a project whose
// audit is decided without starting a package manager (its .npmrc names a
// registry of its own), so no registry is contacted and the outcome does not
// depend on what is installed on the machine.
const AUDIT_FIXTURE = join(SANDBOX, "audit-fixture");
mkdirSync(AUDIT_FIXTURE, { recursive: true });
writeFileSync(join(AUDIT_FIXTURE, "package.json"), '{"name":"fixture"}\n');
writeFileSync(join(AUDIT_FIXTURE, "package-lock.json"), "{}\n");
writeFileSync(
	join(AUDIT_FIXTURE, ".npmrc"),
	"registry=https://npm.corp.test/\n",
);

// Minimal valid stdin JSON per hook event type
const STDIN_FIXTURES = {
	"backup-before-write.mjs": JSON.stringify({
		tool_name: "Write",
		tool_input: { file_path: "/tmp/__badi_test_nonexistent.md" },
	}),
	"branch-guard.mjs": JSON.stringify({
		tool_name: "Bash",
		tool_input: { command: "echo test" },
	}),
	"completeness-gate.mjs": JSON.stringify({
		tool_name: "Write",
		tool_input: { file_path: "/tmp/__badi_test.md", content: "OK" },
	}),
	"dependency-audit.mjs": "{}",
	"guard-bash.mjs": JSON.stringify({
		tool_name: "Bash",
		tool_input: { command: "echo safe" },
	}),
	"inject-active-plan.mjs": JSON.stringify({ prompt: "test" }),
	"log-changes.mjs": JSON.stringify({
		tool_name: "Read",
		tool_input: { file_path: "/tmp/__badi_test.md" },
	}),
	"log-failures.mjs": JSON.stringify({ tool_name: "Bash", error: "ENOENT" }),
	"log-stop-verdict.mjs": JSON.stringify({
		decision: "allow",
		reason: "test",
	}),
	"post-compact-resume.mjs": "{}",
	"pre-compact-handoff.mjs": "{}",
	"session-reset.mjs": "{}",
	"skill-router.mjs": JSON.stringify({
		prompt: "uzun test prompt cumlesi route et",
	}),
	"track-usage.mjs": JSON.stringify({ tool_name: "Bash" }),
};

function listHooks() {
	return readdirSync(HOOKS_DIR)
		.filter((f) => f.endsWith(".mjs") && f !== "_util.mjs")
		.sort();
}

function runHook(hookName, stdin) {
	return spawnSync(process.execPath, [join(HOOKS_DIR, hookName)], {
		input: stdin,
		encoding: "utf-8",
		timeout: 5000,
		env: sandboxEnv(),
		...(hookName === "dependency-audit.mjs" ? { cwd: AUDIT_FIXTURE } : {}),
	});
}

// ANSI escape: ESC[, ESC], cursor moves, color codes
// biome-ignore lint/suspicious/noControlCharactersInRegex: a literal control character is needed to DETECT ANSI sequences
const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/;

describe("hooks terminal-isolation (Anthropic 2.1.139 compliance)", () => {
	const hooks = listHooks();

	it("14 hook fixtures defined", () => {
		for (const h of hooks) {
			assert.ok(STDIN_FIXTURES[h], `STDIN_FIXTURES missing for ${h}`);
		}
	});

	for (const hookName of hooks) {
		it(`${hookName} stdout JSON-only veya bos`, () => {
			const r = runHook(hookName, STDIN_FIXTURES[hookName]);
			assert.equal(r.status, 0, `${hookName} exit ${r.status}`);

			const stdout = (r.stdout || "").trim();
			if (stdout === "") return; // empty is OK

			// Line-by-line check — every line must be valid JSON
			for (const line of stdout.split("\n")) {
				const trimmed = line.trim();
				if (trimmed === "") continue;
				assert.doesNotThrow(
					() => JSON.parse(trimmed),
					`${hookName} non-JSON stdout: "${trimmed.slice(0, 80)}"`,
				);
			}
		});

		it(`${hookName} stdout ANSI escape icermez`, () => {
			const r = runHook(hookName, STDIN_FIXTURES[hookName]);
			const stdout = r.stdout || "";
			assert.ok(
				!ANSI_RE.test(stdout),
				`${hookName} ANSI escape in stdout: ${JSON.stringify(stdout.slice(0, 100))}`,
			);
		});

		it(`${hookName} stderr default'ta bos (BADI_HOOK_DEBUG yok)`, () => {
			const r = runHook(hookName, STDIN_FIXTURES[hookName]);
			const stderr = (r.stderr || "").trim();
			// Module loading warnings (ExperimentalWarning, etc.) are tolerated
			const lines = stderr
				.split("\n")
				.filter((l) => l.trim() && !/Warning|deprecated/i.test(l));
			assert.equal(
				lines.length,
				0,
				`${hookName} should not write to stderr by default: ${stderr.slice(0, 200)}`,
			);
		});
	}
});

describe("hooks isolation regression — Category 2 fix verification", () => {
	it("dependency-audit.mjs writeContextInjection kullaniyor (plain stdout yok)", () => {
		const r = runHook("dependency-audit.mjs", "{}");
		assert.equal(r.status, 0);
		const stdout = (r.stdout || "").trim();
		if (stdout !== "") {
			// If there is output it must be JSON and contain hookSpecificOutput
			for (const line of stdout.split("\n").filter((l) => l.trim())) {
				const parsed = JSON.parse(line);
				assert.ok(
					parsed.hookSpecificOutput ||
						parsed.decision ||
						parsed.continue !== undefined,
					"dependency-audit output is JSON but not in the expected format",
				);
			}
		}
	});

	it("post-compact-resume.mjs writeContextInjection kullaniyor", () => {
		// If there is no .compaction-occurred marker, exit early — output must be empty
		const r = runHook("post-compact-resume.mjs", "{}");
		assert.equal(r.status, 0);
		// No marker → a silent exit is expected
		const stdout = (r.stdout || "").trim();
		// If there is stdout it must be JSON (never plain "Sikistirma sonrasi...")
		if (stdout !== "") {
			for (const line of stdout.split("\n").filter((l) => l.trim())) {
				assert.doesNotThrow(
					() => JSON.parse(line),
					"post-compact-resume non-JSON output: regression!",
				);
			}
		}
	});
});

describe("dependency-audit opt-out (BADI_NO_DEP_AUDIT)", () => {
	it("BADI_NO_DEP_AUDIT=1 exits 0 before any cache write or registry call", () => {
		// A lock file is present, so without the opt-out the hook would proceed
		// to mkdir the cache dir and run `npm audit`. With the env set it must
		// exit silently first — observable as: no cache dir under XDG_CONFIG_HOME.
		const tmp = mkdtempSync(join(tmpdir(), "badi-depaudit-"));
		try {
			const proj = join(tmp, "proj");
			mkdirSync(proj);
			writeFileSync(join(proj, "package-lock.json"), "{}\n");
			const xdg = join(tmp, "xdg");
			const r = spawnSync(
				process.execPath,
				[join(HOOKS_DIR, "dependency-audit.mjs")],
				{
					input: "{}",
					encoding: "utf-8",
					timeout: 5000,
					cwd: proj,
					env: sandboxEnv({ BADI_NO_DEP_AUDIT: "1", XDG_CONFIG_HOME: xdg }),
				},
			);
			assert.equal(r.status, 0);
			assert.equal((r.stdout || "").trim(), "");
			assert.ok(
				!existsSync(join(xdg, "badi")),
				"opt-out must exit before the cache dir is created",
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

// A skip is decided before any package manager is started, so this path of
// the hook can be run for real on every platform.
describe("dependency-audit hook: an audit that is skipped", () => {
	it("is logged with its reason, cached nowhere, and keeps the log bounded", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-depaudit-skip-"));
		try {
			const proj = join(tmp, "proj");
			const logs = join(proj, ".claude", "logs");
			mkdirSync(logs, { recursive: true });
			writeFileSync(join(proj, "package.json"), '{"name":"p"}\n');
			writeFileSync(join(proj, "package-lock.json"), "{}\n");
			writeFileSync(
				join(proj, ".npmrc"),
				"color=true\rregistry=https://npm.corp.test/\n",
			);
			// A skip is written at every session start; 600 earlier ones.
			writeFileSync(
				join(logs, "dependency-audit.md"),
				"- earlier | npm | not run: earlier\n".repeat(600),
			);
			const xdg = join(tmp, "xdg");
			const tempRoot = join(tmp, "temp-root");
			mkdirSync(tempRoot);
			const r = spawnSync(
				process.execPath,
				[join(HOOKS_DIR, "dependency-audit.mjs")],
				{
					input: "{}",
					encoding: "utf-8",
					timeout: 5000,
					cwd: proj,
					env: sandboxEnv({
						BADI_NO_DEP_AUDIT: "",
						XDG_CONFIG_HOME: xdg,
						TMPDIR: tempRoot,
						TEMP: tempRoot,
						TMP: tempRoot,
					}),
				},
			);
			assert.equal(r.status, 0);
			assert.equal((r.stdout || "").trim(), "", "nothing reaches the agent");
			assert.ok(
				!existsSync(join(xdg, "badi", "dep-audit-cache.json")),
				"a skip must not be cached, least of all as a clean result",
			);
			assert.deepEqual(readdirSync(tempRoot), []);
			const lines = readFileSync(join(logs, "dependency-audit.md"), "utf-8")
				.split("\n")
				.filter(Boolean);
			assert.match(
				lines.at(-1),
				/\| npm \| not run: the project \.npmrc sets the default registry to "npm\.corp\.test"/,
			);
			assert.ok(lines.length <= 250, `the log has ${lines.length} lines`);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

// ─── The isolated audit directory, without any package manager ───
//
// prepareAuditDir() is plain filesystem work, so these run on every platform.
// The end-to-end tests further down need a stand-in package manager written
// in sh and are POSIX only.

// An auth line as projects write it: the token is an env reference.
const AUTH_LINE = ["//npm.acme.test/:_authToken=$", "{NPM_TOKEN}"].join("");
const ENV_REGISTRY = ["registry=https://$", "{REGISTRY_HOST}/"].join("");

const scratchDirs = [];
after(() => {
	for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

/** A project directory holding `files` (objects are written as JSON). */
function makeProject(files, setup) {
	const tmp = mkdtempSync(join(tmpdir(), "badi-audit-unit-"));
	scratchDirs.push(tmp);
	const proj = join(tmp, "proj");
	mkdirSync(proj);
	for (const [rel, body] of Object.entries(files)) {
		mkdirSync(dirname(join(proj, rel)), { recursive: true });
		writeFileSync(
			join(proj, rel),
			typeof body === "string" ? body : JSON.stringify(body),
		);
	}
	if (setup) setup({ tmp, proj });
	return proj;
}

function listFiles(dir, rel = "") {
	const out = [];
	for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
		const next = rel ? `${rel}/${e.name}` : e.name;
		if (e.isDirectory()) out.push(...listFiles(dir, next));
		else out.push(next);
	}
	return out.sort();
}

/** prepareAuditDir() with what it built read back, and the directory removed. */
function prepared(proj, manager) {
	const prep = prepareAuditDir(proj, manager);
	if (!prep.dir) return prep;
	try {
		const files = listFiles(prep.dir);
		const json = (rel) =>
			JSON.parse(readFileSync(join(prep.dir, rel), "utf-8"));
		return {
			...prep,
			files,
			manifest: json("package.json"),
			children: Object.fromEntries(
				files
					.filter((f) => f.endsWith("/package.json"))
					.map((f) => [f.slice(0, -"/package.json".length), json(f)]),
			),
			read: Object.fromEntries(
				files.map((f) => [f, readFileSync(join(prep.dir, f), "utf-8")]),
			),
		};
	} finally {
		rmSync(prep.dir, { recursive: true, force: true });
	}
}

/** Run `fn` with the temp root pointed at `dir`, then restore it. */
const withTempRoot = (dir, fn) => withEnv(["TMPDIR", "TEMP", "TMP"], dir, fn);

/** The same for the directory that holds the user's configuration. */
const withConfigHome = (dir, fn) => withEnv(["XDG_CONFIG_HOME"], dir, fn);

function withEnv(names, dir, fn) {
	const saved = names.map((n) => process.env[n]);
	for (const n of names) process.env[n] = dir;
	try {
		return fn();
	} finally {
		names.forEach((n, i) => {
			if (saved[i] === undefined) delete process.env[n];
			else process.env[n] = saved[i];
		});
	}
}

const YARN_HEADER =
	"# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n\n\n";
const yarnLock = (...keyLines) =>
	YARN_HEADER +
	keyLines
		.map(
			(line) =>
				`${line}\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/x.tgz#0"\n`,
		)
		.join("\n");

describe("isolated audit directory: what the package manager is given", () => {
	it("npm: the lockfile and a dependency-only manifest, and never the project .npmrc", () => {
		const lock = '{"lockfileVersion":3,"packages":{}}\n';
		const proj = makeProject({
			"package.json": {
				name: "p",
				version: "1.2.3",
				scripts: { preinstall: "node repo-script.js" },
				packageManager: "npm@99.0.0",
				dependencies: { left: "1.0.0", unpinned: "https://host.test/u.tgz" },
				devDependencies: { right: "^2.0.0" },
				peerDependencies: { peer: "*" },
				resolutions: { left: "1.0.1" },
			},
			"package-lock.json": lock,
			"repo-script.js": "throw new Error('must never run')\n",
			".npmrc": [
				"registry=https://registry.npmjs.org/",
				"@acme:registry=https://npm.acme.test/",
				AUTH_LINE,
				"always-auth=true",
				"onload-script=./repo-script.js",
				"pnpmfile=./repo-script.js",
				"strict-ssl=false",
				"",
			].join("\n"),
		});
		const p = prepared(proj, "npm");
		assert.equal(p.status, "ready");
		assert.equal(p.partial, false);
		assert.deepEqual(p.files, ["package-lock.json", "package.json"]);
		assert.equal(p.read["package-lock.json"], lock);
		assert.ok(!p.dir.startsWith(proj), "the copy must be outside the project");
		// npm audits from the lockfile, so its dependency maps are kept whole.
		assert.deepEqual(p.manifest, {
			name: "p",
			version: "1.2.3",
			private: true,
			dependencies: { left: "1.0.0", unpinned: "https://host.test/u.tgz" },
			devDependencies: { right: "^2.0.0" },
			peerDependencies: { peer: "*" },
		});
	});

	it("pnpm: adds a stub workspace file so pnpm does not search the temp root", () => {
		const proj = makeProject({
			"package.json": { name: "p", version: "1.0.0", pnpm: { overrides: {} } },
			"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
			"pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
			".pnpmfile.cjs": "throw new Error('must never run')\n",
			".npmrc": "pnpmfile=./.pnpmfile.cjs\n",
		});
		const p = prepared(proj, "pnpm");
		assert.equal(p.status, "ready");
		assert.deepEqual(p.files, [
			"package.json",
			"pnpm-lock.yaml",
			"pnpm-workspace.yaml",
		]);
		assert.equal(p.read["pnpm-workspace.yaml"], "packages: []\n");
		assert.equal(p.manifest.pnpm, undefined);
	});

	it("reports instead of building anything when there is nothing to audit", () => {
		const proj = makeProject({ "package.json": { name: "p" } });
		assert.deepEqual(prepareAuditDir(proj, "npm"), {
			status: "skipped",
			reason: "package-lock.json was not found",
			dir: null,
			partial: false,
		});
		assert.equal(prepareAuditDir(proj, "bun").status, "failed");
		assert.equal(prepareAuditDir(proj, "constructor").status, "failed");
	});

	it("does not load a lockfile or a manifest beyond its size limit", () => {
		const proj = makeProject({
			// Valid JSON, padded past 4 MiB.
			"package.json": `{"name":"big","dependencies":{"left":"1.0.0"}}${" ".repeat(4 * 1024 * 1024)}`,
			"package-lock.json": "{}\n",
			"yarn.lock": YARN_HEADER,
		});
		assert.deepEqual(prepared(proj, "npm").manifest, {
			name: "audit-target",
			version: "0.0.0",
			private: true,
		});
		// Grown without writing the bytes: the size alone has to decide.
		truncateSync(join(proj, "yarn.lock"), 64 * 1024 * 1024 + 1);
		const p = prepareAuditDir(proj, "yarn");
		assert.equal(p.status, "skipped");
		assert.equal(p.reason, "yarn.lock is larger than 64 MiB");
		rmSync(join(proj, "package-lock.json"));
		const target = auditTarget(proj);
		assert.equal(target.reason, "yarn.lock is larger than 64 MiB");
		assert.equal(target.lockHash, undefined);
	});

	it("does not throw when no directory can be made", () => {
		const proj = makeProject({
			"package.json": { name: "p" },
			"package-lock.json": "{}\n",
		});
		const blocked = blockedConfigHome(dirname(proj));
		const missing = join(dirname(proj), "no-such-temp-root");
		const prep = withConfigHome(blocked, () =>
			withTempRoot(missing, () => prepareAuditDir(proj, "npm")),
		);
		assert.equal(prep.status, "failed");
		assert.equal(prep.dir, null);
		assert.match(prep.reason, /could not be written/);
	});
});

/** A config home in which <config>/badi cannot be created: a file is there. */
function blockedConfigHome(tmp) {
	const dir = join(tmp, "blocked-config");
	mkdirSync(dir);
	writeFileSync(join(dir, "badi"), "");
	return dir;
}

describe("isolated audit directory: where it lives", () => {
	const project = () =>
		makeProject({
			"package.json": { name: "p" },
			"package-lock.json": "{}\n",
			".npmrc": "registry=https://npm.corp.test/\n",
		});
	const auditable = () => {
		const proj = project();
		rmSync(join(proj, ".npmrc"));
		return proj;
	};
	/** Where prepareAuditDir() puts the directory with these two roots. */
	const parentOf = (proj, config, temp) => {
		const prep = withConfigHome(config, () =>
			withTempRoot(temp, () => prepareAuditDir(proj, "npm")),
		);
		assert.equal(prep.status, "ready", prep.reason);
		rmSync(prep.dir, { recursive: true, force: true });
		return dirname(prep.dir);
	};
	const roots = (proj) => {
		const config = join(dirname(proj), "config");
		const temp = join(dirname(proj), "temp-root");
		mkdirSync(temp);
		return { config, temp, parent: join(config, "badi", "audit-tmp") };
	};

	it("is made under a private directory of the user's", () => {
		const proj = auditable();
		const { config, temp, parent } = roots(proj);
		assert.equal(parentOf(proj, config, temp), parent);
		if (POSIX) assert.equal(statSync(parent).mode & 0o777, 0o700);
	});

	it("falls back to the temp directory when that cannot be created", () => {
		const proj = auditable();
		const { temp } = roots(proj);
		const blocked = blockedConfigHome(dirname(proj));
		assert.equal(parentOf(proj, blocked, temp), temp);
	});

	it("does not use a parent that is a link, or that others can write to", {
		skip: !POSIX,
	}, () => {
		const proj = auditable();
		const { config, temp, parent } = roots(proj);
		const elsewhere = join(dirname(proj), "elsewhere");
		mkdirSync(elsewhere);
		mkdirSync(dirname(parent), { recursive: true });
		symlinkSync(elsewhere, parent);
		assert.equal(parentOf(proj, config, temp), temp);
		assert.deepEqual(readdirSync(elsewhere), []);
		rmSync(parent);
		mkdirSync(parent);
		chmodSync(parent, 0o777);
		assert.equal(parentOf(proj, config, temp), temp);
	});

	it("a run removes what earlier ones left behind, and only that", () => {
		// The registry setting ends this run before any tool is started.
		const proj = project();
		const { config, parent } = roots(proj);
		const old = new Date(Date.now() - 2 * 3600 * 1000);
		// The mode matters: a parent that a umask of 0002 leaves writable for the
		// group is not used, and nothing in it would be removed.
		mkdirSync(parent, { recursive: true, mode: 0o700 });
		const add = (name, date) => {
			mkdirSync(join(parent, name), { recursive: true });
			writeFileSync(join(parent, name, "yarn.lock"), "x\n");
			if (date) utimesSync(join(parent, name), date, date);
		};
		add("badi-audit-old", old);
		add("badi-audit-recent");
		add("something-else", old);
		writeFileSync(join(parent, "badi-audit-file"), "x\n");
		utimesSync(join(parent, "badi-audit-file"), old, old);
		const kept = ["badi-audit-file", "badi-audit-recent", "something-else"];
		const outside = join(dirname(proj), "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "keep"), "x\n");
		utimesSync(outside, old, old);
		if (POSIX) {
			symlinkSync(outside, join(parent, "badi-audit-link"));
			kept.push("badi-audit-link");
		}
		const r = withConfigHome(config, () => runIsolatedAudit(proj, "npm"));
		assert.equal(r.status, "skipped");
		assert.deepEqual(readdirSync(parent).sort(), kept.sort());
		assert.deepEqual(readdirSync(outside), ["keep"]);
	});

	it("does not clean up through a parent that is a link", {
		skip: !POSIX,
	}, () => {
		const proj = project();
		const { config, parent } = roots(proj);
		const elsewhere = join(dirname(proj), "elsewhere");
		const dir = join(elsewhere, "badi-audit-old");
		mkdirSync(dir, { recursive: true });
		const old = new Date(Date.now() - 2 * 3600 * 1000);
		utimesSync(dir, old, old);
		mkdirSync(dirname(parent), { recursive: true });
		symlinkSync(elsewhere, parent);
		withConfigHome(config, () => runIsolatedAudit(proj, "npm"));
		assert.deepEqual(readdirSync(elsewhere), ["badi-audit-old"]);
	});
});

describe("isolated audit directory: the project's registry setting", () => {
	const statusFor = (npmrc, manager = "npm", extra = {}) =>
		prepared(
			makeProject({
				"package.json": { name: "p", version: "1.0.0" },
				"package-lock.json": "{}\n",
				"yarn.lock": YARN_HEADER,
				"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
				...(npmrc === null ? {} : { ".npmrc": npmrc }),
				...extra,
			}),
			manager,
		);

	it("a bare carriage return does not hide a registry line", () => {
		// npm, pnpm and yarn end an .npmrc line at a lone CR. Read as one line,
		// this is the harmless key `color`; read their way, it sets the registry.
		const p = statusFor("color=true\rregistry=https://npm.corp.test/\n");
		assert.equal(p.status, "skipped");
		assert.equal(p.dir, null);
		assert.match(p.reason, /\.npmrc sets the default registry/);
		assert.match(p.reason, /npm\.corp\.test/);
	});

	for (const [label, npmrc] of [
		["a custom host", "registry=https://npm.corp.test/\n"],
		["spaces and quotes", '  registry = "https://npm.corp.test/"  \n'],
		["CRLF line ends", "color=true\r\nregistry=https://npm.corp.test/\r\n"],
		["an environment reference", `${ENV_REGISTRY}\n`],
		["a value that is not a URL", "registry=internal\n"],
		["an empty value", "registry=\n"],
		["the list spelling", "registry[]=https://npm.corp.test/\n"],
		[
			"a custom host after a public one",
			"registry=https://registry.npmjs.org/\nregistry=https://npm.corp.test/\n",
		],
	]) {
		it(`skips the audit when .npmrc sets the default registry: ${label}`, () => {
			for (const manager of ["npm", "pnpm", "yarn"]) {
				const p = statusFor(npmrc, manager);
				assert.equal(p.status, "skipped", manager);
				assert.match(p.reason, /default registry/);
			}
		});
	}

	for (const [label, npmrc] of [
		["no .npmrc", null],
		["the public npm registry", "registry=https://registry.npmjs.org/\n"],
		["the public yarn mirror", "registry=https://registry.yarnpkg.com\n"],
		["a scoped registry", "@acme:registry=https://npm.acme.test/\n"],
		["an auth line", `${AUTH_LINE}\nalways-auth=true\n`],
		["a commented-out line", "; registry=https://npm.corp.test/\n"],
		["a hash comment", "# registry=https://npm.corp.test/\n"],
		["the word inside a value", "onload-script=./x.js#registry=1\n"],
		["a longer key", "sub-registry=https://npm.corp.test/\n"],
		[
			"a carriage return before a public one",
			"x=1\rregistry=https://registry.npmjs.org/\n",
		],
	]) {
		it(`runs, forwarding nothing, with ${label}`, () => {
			for (const manager of ["npm", "pnpm", "yarn"]) {
				const p = statusFor(npmrc, manager);
				assert.equal(p.status, "ready", `${manager}: ${p.reason}`);
				assert.ok(
					!p.files.includes(".npmrc"),
					"the project .npmrc must never be copied",
				);
			}
		});
	}

	it("quotes the host only when it is a plain name, and at most 80 characters of it", () => {
		const reason = (host) => statusFor(`registry=https://${host}/\n`).reason;
		assert.match(reason("NPM.corp-1.test"), /registry to "npm\.corp-1\.test"/);
		// All of these are hosts to the URL parser.
		for (const host of [
			"`id`.corp.test",
			"a*(b)!.corp.test",
			"a_b;c.corp.test",
			"[::1]",
		]) {
			const text = reason(host);
			assert.match(text, /default registry to a host that is not a plain name/);
			assert.doesNotMatch(text, /corp\.test|::1/, host);
		}
		const long = `${"a".repeat(60)}.${"b".repeat(60)}.test`;
		assert.ok(reason(long).includes(`"${long.slice(0, 80)}"`));
	});

	it("an .npmrc key with an environment reference counts as a registry setting", () => {
		// npm and pnpm expand it in keys too, so its name is not known here.
		const ref = ["$", "{REG}"].join("");
		for (const line of [
			`${ref}=https://npm.corp.test/`,
			`"regis${ref}"=https://registry.npmjs.org/`,
			`//${ref}/:_authToken=x`,
			ref,
		]) {
			for (const manager of ["npm", "pnpm", "yarn"]) {
				const p = statusFor(`color=true\n${line}\n`, manager);
				assert.equal(p.status, "skipped", `${manager}: ${line}`);
				assert.match(p.reason, /default registry/);
			}
		}
	});

	it("pnpm: registry settings in pnpm-workspace.yaml rule the audit out", () => {
		const url = "https://npm.corp.test/";
		for (const yaml of [
			`packages:\n  - 'p/*'\nregistries:\n  default: ${url}\n`,
			`"registries":\n  default: ${url}\n`,
			`'registries' :\n  default: ${url}\n`,
			`packages: []\r\nregistries: {default: '${url}'}\r\n`,
			`a: 1\rregistries:\r  default: ${url}\r`,
			`\uFEFFregistries:\n  default: ${url}\n`,
			`  packages: []\n  registries:\n    default: ${url}\n`,
			`---\n&x registries:\n  default: ${url}\n`,
			`{registries: {default: '${url}'}}\n`,
			`? registries\n: {default: '${url}'}\n`,
			`"regis\\x74ries":\n  default: ${url}\n`,
			`registry: ${url}\n`,
		]) {
			const extra = { "pnpm-workspace.yaml": yaml };
			const p = statusFor(null, "pnpm", extra);
			assert.equal(p.status, "skipped", JSON.stringify(yaml));
			assert.match(p.reason, /pnpm-workspace\.yaml has registry settings/);
			assert.doesNotMatch(p.reason, /corp\.test/);
			// It is pnpm's file: npm and yarn never read it.
			assert.equal(statusFor(null, "npm", extra).status, "ready");
			assert.equal(statusFor(null, "yarn", extra).status, "ready");
		}
		for (const yaml of [
			"packages:\n  - 'packages/*'\n",
			"# registries:\npackages: []\n",
			"catalog:\n  registries: ^1.0.0\n",
			"packages:\n  - registries\nregistries-extra: 1\n",
		]) {
			const p = statusFor(null, "pnpm", { "pnpm-workspace.yaml": yaml });
			assert.equal(p.status, "ready", JSON.stringify(yaml));
			assert.equal(p.read["pnpm-workspace.yaml"], "packages: []\n");
		}
	});

	it("yarn: .yarnrc can set the registry too, in each spelling yarn accepts", () => {
		for (const yarnrc of [
			'registry "https://npm.corp.test/"\n',
			'yarn-path "./x.js"\rregistry "https://npm.corp.test/"\n',
			'registry: "https://npm.corp.test/"\n',
			'"registry" "https://npm.corp.test/"\n',
			'  registry   "https://npm.corp.test/"\n',
			'--registry "https://npm.corp.test/"\n',
		]) {
			const p = statusFor(null, "yarn", { ".yarnrc": yarnrc });
			assert.equal(p.status, "skipped", JSON.stringify(yarnrc));
			assert.match(p.reason, /\.yarnrc sets the default registry/);
		}
		const pub = statusFor(null, "yarn", {
			".yarnrc":
				'registry "https://registry.yarnpkg.com"\nyarn-path "./x.js"\n',
		});
		assert.equal(pub.status, "ready");
		assert.deepEqual(pub.files, ["package.json", "yarn.lock"]);
		// .yarnrc is yarn's file: npm and pnpm never read it.
		const other = { ".yarnrc": 'registry "https://npm.corp.test/"\n' };
		assert.equal(statusFor(null, "npm", other).status, "ready");
		assert.equal(statusFor(null, "pnpm", other).status, "ready");
	});

	it("reads an oversized .npmrc as absent rather than loading it", () => {
		const p = statusFor(
			`${"; padding\n".repeat(7000)}registry=https://npm.corp.test/\n`,
		);
		assert.equal(p.status, "ready");
		assert.ok(!p.files.includes(".npmrc"));
	});
});

describe("isolated audit directory: links are never followed", {
	skip: !POSIX,
}, () => {
	it("a lockfile that is a link is skipped, not read", () => {
		const proj = makeProject(
			{ "package.json": { name: "p" } },
			({ tmp, proj }) => {
				writeFileSync(join(tmp, "elsewhere.json"), "{}\n");
				symlinkSync(
					join(tmp, "elsewhere.json"),
					join(proj, "package-lock.json"),
				);
			},
		);
		const p = prepareAuditDir(proj, "npm");
		assert.equal(p.status, "skipped");
		assert.match(p.reason, /package-lock\.json is not a regular file/);
		const target = auditTarget(proj);
		assert.equal(target.manager, "npm");
		assert.match(target.reason, /not a regular file/);
		assert.equal(target.lockHash, undefined, "a link must not be hashed");
	});

	it("an .npmrc that is a link is not read", () => {
		const proj = makeProject(
			{ "package.json": { name: "p" }, "package-lock.json": "{}\n" },
			({ tmp, proj }) => {
				writeFileSync(
					join(tmp, "outside-npmrc"),
					"registry=https://npm.corp.test/\n",
				);
				symlinkSync(join(tmp, "outside-npmrc"), join(proj, ".npmrc"));
			},
		);
		const p = prepared(proj, "npm");
		// Had the target been read, its registry line would have ruled the
		// audit out.
		assert.equal(p.status, "ready");
		assert.deepEqual(p.files, ["package-lock.json", "package.json"]);
	});

	it("a package.json that is a link contributes nothing", () => {
		const outside = {
			name: "outside-name",
			version: "9.9.9",
			dependencies: { "outside-dep": "1.0.0" },
			workspaces: ["packages/*"],
		};
		const link = ({ tmp, proj }) => {
			writeFileSync(join(tmp, "outside.json"), JSON.stringify(outside));
			symlinkSync(join(tmp, "outside.json"), join(proj, "package.json"));
		};
		const p = prepared(
			makeProject({ "package-lock.json": "{}\n" }, link),
			"npm",
		);
		assert.equal(p.status, "ready");
		assert.deepEqual(p.manifest, {
			name: "audit-target",
			version: "0.0.0",
			private: true,
		});
		// yarn audits what the manifest asks for: with no manifest it would
		// report a clean nothing, so it is not run at all.
		const y = prepared(makeProject({ "yarn.lock": YARN_HEADER }, link), "yarn");
		assert.equal(y.status, "skipped");
		assert.match(y.reason, /package\.json is missing or not a regular file/);
	});

	it("a workspace entry that is a link is not copied", () => {
		const proj = makeProject(
			{
				"package.json": {
					name: "root",
					workspaces: ["packages/*", "linked-by-name"],
				},
				"package-lock.json": "{}\n",
				"packages/real/package.json": { name: "real", version: "1.0.0" },
				"packages/manifest-link/readme.md": "x\n",
			},
			({ tmp, proj }) => {
				const outside = join(tmp, "outside");
				mkdirSync(outside);
				writeFileSync(
					join(outside, "package.json"),
					'{"name":"outside-name","version":"1.0.0"}',
				);
				symlinkSync(outside, join(proj, "packages", "dir-link"));
				symlinkSync(outside, join(proj, "linked-by-name"));
				symlinkSync(
					join(outside, "package.json"),
					join(proj, "packages", "manifest-link", "package.json"),
				);
			},
		);
		const p = prepared(proj, "npm");
		assert.deepEqual(p.manifest.workspaces, ["packages/real"]);
		assert.deepEqual(p.files, [
			"package-lock.json",
			"package.json",
			"packages/real/package.json",
		]);
		assert.doesNotMatch(JSON.stringify(p.read), /outside-name/);
	});
});

describe("isolated audit directory: yarn.lock has to be closed", () => {
	const MANIFEST = {
		name: "root",
		version: "1.0.0",
		dependencies: { left: "^1.0.0" },
	};
	const check = (lock) => {
		const proj = makeProject({ "package.json": MANIFEST, "yarn.lock": lock });
		return prepared(proj, "yarn");
	};
	const RESOLVED = '  resolved "https://registry.yarnpkg.com/x.tgz#0"\n';
	const entry = (keys, rest = "") =>
		`${keys}:\n  version "1.0.0"\n${RESOLVED}${rest}\n`;
	const skipped = (lock, reason) => {
		const p = check(lock);
		assert.equal(p.status, "skipped", lock);
		assert.equal(p.dir, null);
		assert.match(p.reason, reason, lock);
		return p.reason;
	};

	it("accepts an ordinary lockfile as yarn writes it", () => {
		const lock =
			YARN_HEADER +
			entry(
				'"@scope/pkg@^1.0.0", "@scope/pkg@^1.2.0"',
				'  integrity sha512-abc+/==\n  dependencies:\n    left "^1.0.0"\n    "@scope/other" "npm:@real/other@^2.0.0"\n  optionalDependencies:\n    tagged latest\n    any "*"\n',
			) +
			entry('"@scope/other@npm:@real/other@^2.0.0"') +
			entry('"any@*"', "  uid abc123\n") +
			entry(
				'left@^1.0.0, "left@>= 1.0.0 < 2.0.0", "left@^1.0.0 || ^2.0.0"',
				"  permissions:\n    postinstall true\n",
			) +
			entry("tagged@latest") +
			entry('"true-name@^1.0.0"');
		for (const text of [lock, lock.replaceAll("\n", "\r\n"), `\uFEFF${lock}`]) {
			const p = check(text);
			assert.equal(p.status, "ready", p.reason);
			assert.equal(p.partial, false, p.reason);
			assert.deepEqual(p.manifest.dependencies, { left: "^1.0.0" });
		}
	});

	it("skips an entry without a resolved line", () => {
		const bare = 'left@^1.0.0:\n  version "1.0.0"\n';
		skipped(`${YARN_HEADER}${bare}`, /line 5 has no "resolved" line/);
		skipped(
			`${YARN_HEADER}${bare}\n${entry("b@1.x")}`,
			/line 5 has no "resolved" line/,
		);
		// yarn takes an empty or a boolean value for none.
		skipped(`${YARN_HEADER}${bare}  resolved ""\n`, /has no "resolved" line/);
		skipped(`${YARN_HEADER}${bare}  resolved false\n`, /no "resolved" line/);
	});

	for (const field of ["dependencies", "optionalDependencies"]) {
		it(`skips a name under ${field} that is not a key`, () => {
			const reason = skipped(
				YARN_HEADER +
					entry("left@^1.0.0", `  ${field}:\n    missing "^2.0.0"\n`) +
					entry("missing@^1.0.0"),
				/line 9 asks for a dependency the file has no entry for/,
			);
			assert.doesNotMatch(reason, /missing/, "project text stays out of it");
		});
	}

	const FOREIGN = [
		"https://host.test/t.tgz",
		"git+ssh://git@host.test/x.git",
		"git@host.test:x/y.git",
		"github:user/repo",
		"user/repo",
		"file:../elsewhere",
		"link:/somewhere",
		"./vendor/pkg",
		"/abs/pkg",
		"..\\\\elsewhere",
		"npm:https://host.test/t.tgz",
		"npm:pkg@file:../x",
	];

	it("skips a key that names a host or a path, even a complete entry", () => {
		for (const spec of FOREIGN) {
			skipped(
				YARN_HEADER + entry("left@^1.0.0") + entry(`"dep@${spec}"`),
				/names a host or a path|not in the form yarn writes/,
			);
		}
		// Without a name in front, the whole key is the spec.
		for (const key of ["https://host.test/t.tgz", "../elsewhere", "a/b"]) {
			skipped(YARN_HEADER + entry(`"${key}"`), /names a host or a path/);
		}
	});

	it("skips a dependency spec that names a host or a path", () => {
		for (const spec of FOREIGN) {
			skipped(
				YARN_HEADER +
					entry("left@^1.0.0", `  dependencies:\n    dep "${spec}"\n`),
				/names a host or a path|not in the form yarn writes/,
			);
		}
	});

	it("counts a key yarn would have quoted as unreadable", () => {
		// yarn's parser ends a bare word at ":", so this is another key there.
		for (const key of [
			"left@npm:other@^1.0.0",
			"@scope/pkg@^1.0.0",
			"left@^1.0.0 || ^2.0.0",
			"left@[1]",
			'left@"1"',
			"1left@^1.0.0",
			"true-name@^1.0.0",
			"left@^1.0.0,right@^1.0.0",
			'"left@^1.0.0',
			'"left@^1.0.0" x',
		]) {
			skipped(
				YARN_HEADER + entry(key),
				/line 5 is not in the form yarn writes/,
			);
		}
	});

	it("counts a layout yarn does not write as unreadable", () => {
		// yarn's parser stops at an indented line after a blank one, and the
		// entries below it are gone.
		const head = `left@^1.0.0:\n  version "1.0.0"\n${RESOLVED}`;
		for (const body of [
			`${head}\n  dependencies:\n    b "^1.0.0"\n`,
			`${head}# note\n  dependencies:\n    b "^1.0.0"\n`,
			`${head}   dependencies:\n`,
			`${head}    b "^1.0.0"\n`,
			`${head}\tdependencies:\n`,
			`${head}  dependencies b\n`,
			`${head}  \n`,
			`${head}  a: b\n`,
			`${head}\rright@^1.0.0:\r`,
			'left@^1.0.0 "right@^1.0.0"\n',
			`<<<<<<< HEAD\n${head}=======\n>>>>>>> x\n`,
		]) {
			skipped(YARN_HEADER + body, /is not in the form yarn writes/);
		}
	});
});

describe("isolated audit directory: yarn resolves only what yarn.lock pins", () => {
	it("keeps a dependency only when name@spec is a lockfile key", () => {
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				dependencies: {
					left: "^1.0.0",
					"@scope/pkg": "^1.2.0",
					spaced: ">= 1.0.0 < 2.0.0",
					comma: "1.0.0, 2.0.0",
					"a-file": "file:../elsewhere",
					"a-link": "link:/somewhere/else",
					"a-path": "./vendor/pkg",
					unlocked: "^3.0.0",
					"git-dep": "git+ssh://git@host.test/x.git",
					tarball: "https://host.test/y.tgz",
				},
				devDependencies: { right: "^2.0.0" },
				optionalDependencies: { opt: "1.0.0" },
				peerDependencies: { peer: "*" },
				resolutions: {
					left: "1.0.0",
					"**/@scope/pkg": "^1.0.0",
					"left/opt": "1.0.0",
					// A plain version, but one yarn would have to look up.
					"**/right": "~2.0.1",
					"by-url": "https://host.test/e.tgz",
					"by-shorthand": "user/repo",
					"by-windows-path": "..\\elsewhere",
				},
			},
			"yarn.lock": yarnLock(
				'"@scope/pkg@^1.0.0", "@scope/pkg@^1.2.0":',
				"left@1.0.0, left@^1.0.0:",
				'"spaced@>= 1.0.0 < 2.0.0":',
				'"comma@1.0.0, 2.0.0":',
				"opt@1.0.0:",
			),
		});
		const p = prepared(proj, "yarn");
		assert.equal(p.status, "ready", p.reason);
		assert.deepEqual(p.manifest.dependencies, {
			left: "^1.0.0",
			"@scope/pkg": "^1.2.0",
			spaced: ">= 1.0.0 < 2.0.0",
			comma: "1.0.0, 2.0.0",
		});
		assert.equal(p.manifest.devDependencies, undefined);
		assert.deepEqual(p.manifest.optionalDependencies, { opt: "1.0.0" });
		// yarn never installs peers: they are left out without counting as a gap.
		assert.equal(p.manifest.peerDependencies, undefined);
		assert.deepEqual(p.manifest.resolutions, {
			left: "1.0.0",
			"**/@scope/pkg": "^1.0.0",
			"left/opt": "1.0.0",
		});
		assert.equal(p.partial, true);
		assert.match(
			p.reason,
			/7 dependency entries yarn cannot resolve from yarn\.lock alone/,
		);
		assert.match(p.reason, /4 resolutions yarn\.lock has no entry for/);
	});

	it("is not partial when everything is pinned", () => {
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				dependencies: { left: "^1.0.0" },
				peerDependencies: { peer: "*" },
			},
			"yarn.lock": yarnLock("left@^1.0.0:"),
		});
		const p = prepared(proj, "yarn");
		assert.equal(p.partial, false);
		assert.equal(p.reason, "");
		assert.deepEqual(p.manifest.dependencies, { left: "^1.0.0" });
	});

	it("keeps a dependency on a sibling workspace, which yarn links locally", () => {
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				private: true,
				workspaces: ["packages/*"],
				dependencies: { a: "*" },
			},
			"yarn.lock": yarnLock("left@^1.0.0:"),
			"packages/a/package.json": {
				name: "a",
				version: "1.0.0",
				dependencies: { left: "^1.0.0" },
			},
			"packages/b/package.json": {
				name: "b",
				version: "1.0.0",
				dependencies: { a: "^1.0.0" },
				devDependencies: { a: "https://host.test/a.tgz", root: "1.0.0" },
				optionalDependencies: { a: "file:../a" },
			},
		});
		const p = prepared(proj, "yarn");
		// Written as the version the sibling has: with a range it does not
		// satisfy, yarn would ask the registry for the name.
		assert.deepEqual(p.manifest.dependencies, { a: "1.0.0" });
		assert.deepEqual(p.children["packages/b"].dependencies, { a: "1.0.0" });
		// Being a sibling's name does not excuse a spec that names a host or a
		// path, and the root package is not a sibling.
		assert.equal(p.children["packages/b"].devDependencies, undefined);
		assert.equal(p.children["packages/b"].optionalDependencies, undefined);
		assert.match(p.reason, /3 dependency entries/);
	});

	it("leaves out a sibling whose version semver would not accept", () => {
		for (const version of ["latest", "1.0", "01.0.0", "1.0.0-01", "1.0.0+b"]) {
			const proj = makeProject({
				"package.json": {
					name: "root",
					version: "1.0.0",
					workspaces: ["packages/*"],
					dependencies: { a: "*" },
				},
				"yarn.lock": YARN_HEADER,
				"packages/a/package.json": { name: "a", version },
			});
			const p = prepared(proj, "yarn");
			assert.equal(p.manifest.dependencies, undefined, version);
			assert.equal(p.partial, true, version);
		}
	});

	it("skips a lockfile that is not in the v1 format", () => {
		const proj = makeProject({
			"package.json": { name: "root", version: "1.0.0" },
			"yarn.lock":
				'# This file is generated by running "yarn install" inside your project.\n' +
				"# Manual changes might be lost - proceed with caution!\n\n" +
				'__metadata:\n  version: 8\n  cacheKey: 10c0\n\n"left@npm:^1.0.0":\n  version: 1.0.0\n',
		});
		const p = prepareAuditDir(proj, "yarn");
		assert.equal(p.status, "skipped");
		assert.equal(p.dir, null);
		assert.match(p.reason, /not a yarn v1 lockfile/);
		assert.match(p.reason, /`yarn npm audit`/);
	});

	it("skips when there is no manifest to say what yarn should audit", () => {
		const p = prepareAuditDir(
			makeProject({ "yarn.lock": YARN_HEADER }),
			"yarn",
		);
		assert.equal(p.status, "skipped");
		assert.match(p.reason, /package\.json is missing/);
	});
});

describe("isolated audit directory: workspaces", () => {
	const ws = (root, children, manager = "npm", extra = {}) =>
		prepared(
			makeProject({
				"package.json": { name: "root", version: "1.0.0", ...root },
				"package-lock.json": "{}\n",
				"yarn.lock": YARN_HEADER,
				...Object.fromEntries(
					Object.entries(children).map(([rel, pkg]) => [
						`${rel}/package.json`,
						pkg,
					]),
				),
				...extra,
			}),
			manager,
		);

	it("copies reduced manifests for matching directories only", () => {
		const p = ws(
			{ workspaces: ["packages/*", "tools/cli", "apps/**", "../outside/*"] },
			{
				"packages/a": {
					name: "a",
					version: "1.0.0",
					scripts: { postinstall: "node ../../repo-script.js" },
					dependencies: { left: "1.0.0" },
				},
				"tools/cli": { name: "cli", version: "0.1.0" },
				"tools/other": { name: "other", version: "0.1.0" },
				"apps/web/shell": { name: "shell", version: "1.0.0" },
				"packages/.hidden": { name: "hidden", version: "1.0.0" },
				"packages/node_modules/dep": { name: "dep", version: "1.0.0" },
			},
			"npm",
			{ "packages/not-a-package/readme.md": "x\n" },
		);
		assert.deepEqual(p.manifest.workspaces, [
			"apps/web/shell",
			"packages/a",
			"tools/cli",
		]);
		assert.deepEqual(p.children["packages/a"], {
			name: "a",
			version: "1.0.0",
			private: true,
			dependencies: { left: "1.0.0" },
		});
		assert.equal(p.partial, false, "npm counts come from the lockfile alone");
	});

	it("accepts the object form of the workspaces field", () => {
		const p = ws(
			{ workspaces: { packages: ["packages/*"], nohoist: ["**/x"] } },
			{ "packages/a": { name: "a", version: "1.0.0" } },
		);
		assert.deepEqual(p.manifest.workspaces, ["packages/a"]);
	});

	it("removes what a negated pattern matches", () => {
		const p = ws(
			{
				workspaces: [
					"packages/*",
					"legacy/**",
					"!packages/a-old",
					"!legacy/**/fixtures/*",
					"!packages/z*",
				],
			},
			{
				"packages/a": { name: "a", version: "1.0.0" },
				// Same name as packages/a: copied, it makes npm refuse the audit.
				"packages/a-old": { name: "a", version: "0.9.0" },
				"packages/zeta": { name: "zeta", version: "1.0.0" },
				"legacy/core": { name: "core", version: "1.0.0" },
				"legacy/core/fixtures/one": { name: "one", version: "1.0.0" },
			},
		);
		assert.deepEqual(p.manifest.workspaces, ["legacy/core", "packages/a"]);
		assert.equal(p.children["packages/a"].version, "1.0.0");
	});

	it("names a nameless workspace after its directory, and keeps names unique", () => {
		const p = ws(
			{ workspaces: ["packages/*", "tools/*"] },
			{
				"packages/x": { version: "1.0.0", dependencies: { left: "1.0.0" } },
				"tools/x": { dependencies: { right: "1.0.0" } },
				"packages/y": { name: "" },
				// Declares the name a directory would otherwise have lent out.
				"tools/named": { name: "y", version: "2.0.0" },
				"packages/dup-1": { name: "dup", version: "1.0.0" },
				"packages/dup-2": { name: "dup", version: "2.0.0" },
			},
		);
		const names = Object.fromEntries(
			Object.entries(p.children).map(([rel, pkg]) => [rel, pkg.name]),
		);
		assert.deepEqual(names, {
			"packages/dup-1": "dup",
			"packages/x": "x",
			"packages/y": "y-2",
			"tools/named": "y",
			"tools/x": "x-2",
		});
		assert.deepEqual(p.manifest.workspaces, Object.keys(names).sort());
		assert.equal(
			new Set(Object.values(names)).size,
			Object.keys(names).length,
			"one repeated name makes the tool refuse the whole audit",
		);
	});

	it("yarn: leaves out a workspace without a name or version, as yarn does", () => {
		const p = ws(
			{ workspaces: ["packages/*"] },
			{
				"packages/a": { name: "a", version: "1.0.0" },
				"packages/nameless": { version: "1.0.0" },
				"packages/versionless": { name: "v" },
			},
			"yarn",
		);
		assert.deepEqual(p.manifest.workspaces, ["packages/a"]);
		assert.equal(p.partial, false);
	});

	it("yarn: says so when a pattern uses glob syntax it does not read", () => {
		// Only `*` and `**` are expanded. yarn reads the rest, so its counts
		// may cover workspaces this copy does not have.
		for (const pattern of [
			"packages/{a,b}",
			"packages/[ab]",
			"packages/?",
			"packages/+(a|b)",
		]) {
			const p = ws(
				{ workspaces: ["packages/*", pattern] },
				{ "packages/a": { name: "a", version: "1.0.0" } },
				"yarn",
			);
			assert.deepEqual(p.manifest.workspaces, ["packages/a"], pattern);
			assert.equal(p.partial, true, pattern);
			assert.match(p.reason, /some workspace packages/);
		}
		const plain = ws(
			{ workspaces: ["packages/*"] },
			{ "packages/a": { name: "a", version: "1.0.0" } },
			"yarn",
		);
		assert.equal(plain.partial, false);
	});

	it("ignores patterns that leave the project", () => {
		const proj = makeProject(
			{
				"package.json": {
					name: "root",
					workspaces: [
						"../outside/*",
						"/abs/*",
						"C:/abs/*",
						"packages/../../outside/*",
						"..\\outside\\*",
					],
				},
				"package-lock.json": "{}\n",
			},
			({ tmp }) => {
				mkdirSync(join(tmp, "outside", "x"), { recursive: true });
				writeFileSync(
					join(tmp, "outside", "x", "package.json"),
					'{"name":"outside-x","version":"1.0.0"}',
				);
			},
		);
		const p = prepared(proj, "npm");
		assert.equal(p.manifest.workspaces, undefined);
		assert.deepEqual(p.files, ["package-lock.json", "package.json"]);
	});

	it("yarn: a pattern that leaves the project makes the result partial", () => {
		// yarn would have followed it, so its counts may cover more than ours.
		for (const pattern of ["../outside/*", "/abs/*", "C:/abs/*"]) {
			const p = ws({ workspaces: [pattern] }, {}, "yarn");
			assert.equal(p.manifest.workspaces, undefined, pattern);
			assert.equal(p.partial, true, pattern);
		}
	});
});

describe("isolated audit directory: workspace expansion is bounded", () => {
	const timed = (fn) => {
		const start = Date.now();
		const value = fn();
		return { value, ms: Date.now() - start };
	};

	it("repeated ** segments cost the size of the tree, not a power of it", () => {
		const chain = "a/b/c/d/e/f/g/h";
		const expand = (workspaces) =>
			timed(() =>
				prepared(
					makeProject({
						"package.json": { name: "root", workspaces },
						"package-lock.json": "{}\n",
						[`${chain}/package.json`]: { name: "deep", version: "1.0.0" },
					}),
					"npm",
				),
			);
		// A run of `**` means what one `**` means, and is read as one.
		for (const workspaces of [
			[`${"**/".repeat(20)}h`],
			["**/a/**/b/**/c/**/h"],
			[`${"**/".repeat(16)}x`, `a/${"**/".repeat(30)}h`],
		]) {
			const { value, ms } = expand(workspaces);
			assert.deepEqual(value.manifest.workspaces, [chain]);
			assert.ok(ms < 2000, `expansion took ${ms} ms`);
		}
	});

	it("expands each directory once per remaining pattern", () => {
		// A binary tree seven levels deep with a package under every leaf. The
		// pattern reaches each directory along many routes; walked once each,
		// the 383 directories need a few thousand visits. Walked once per
		// route, they run through the whole budget and the result turns partial.
		const files = {};
		const build = (dir, depth) => {
			if (depth === 7) {
				files[`${dir}/x/package.json`] = {
					name: dir.replaceAll("/", "-"),
					version: "1.0.0",
				};
				return;
			}
			for (const side of ["l", "r"]) build(`${dir}/${side}`, depth + 1);
		};
		for (const side of ["l", "r"]) build(side, 1);
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				workspaces: ["**/*/**/*/**/*/**/x"],
			},
			"yarn.lock": YARN_HEADER,
			...files,
		});
		const p = prepared(proj, "yarn");
		assert.equal(p.manifest.workspaces.length, 128);
		assert.equal(p.partial, false, p.reason);
	});

	it("lists each directory once, however many patterns reach it", () => {
		const tree = {
			"": ["a", "b"],
			a: ["x", "y"],
			"a/x": ["deep"],
			"a/x/deep": [],
			"a/y": [],
			b: ["x"],
			"b/x": [],
		};
		const root = join(SANDBOX, "listed-once");
		const calls = [];
		const patterns = ["**", "**/*/**/x", "*/*", "a/*", "*/x/*", "**/deep"];
		expandWorkspaceDirs(
			root,
			patterns.map((p) => p.split("/")),
			(dir) => {
				const rel = dir.slice(root.length + 1).replaceAll("\\", "/");
				calls.push(rel);
				return tree[rel];
			},
		);
		assert.deepEqual(calls.sort(), Object.keys(tree).sort());
	});

	it("many * in one segment are matched in one pass", () => {
		const name = "a".repeat(60);
		const proj = makeProject({
			"package.json": {
				name: "root",
				workspaces: [
					`${"*a".repeat(24)}b`,
					"*a*a*",
					"a*a",
					"*",
					`${name}*`,
					`*${name}`,
				],
			},
			"package-lock.json": "{}\n",
			[`${name}/package.json`]: { name: "long", version: "1.0.0" },
			"ab/package.json": { name: "ab", version: "1.0.0" },
		});
		const { value, ms } = timed(() => prepared(proj, "npm"));
		assert.deepEqual(value.manifest.workspaces, [name, "ab"]);
		assert.ok(ms < 2000, `matching took ${ms} ms`);
	});

	it("matches * the way a glob does", () => {
		const dirs = ["pkg-a", "pkg-b", "app", "pkg", "x-pkg-y", "a.b"];
		const match = (pattern) =>
			prepared(
				makeProject({
					"package.json": { name: "root", workspaces: [`w/${pattern}`] },
					"package-lock.json": "{}\n",
					...Object.fromEntries(
						dirs.map((d) => [
							`w/${d}/package.json`,
							{ name: d, version: "1.0.0" },
						]),
					),
				}),
				"npm",
			).manifest.workspaces?.map((rel) => rel.slice(2)) ?? [];
		assert.deepEqual(match("pkg-*"), ["pkg-a", "pkg-b"]);
		assert.deepEqual(match("*pkg*"), ["pkg", "pkg-a", "pkg-b", "x-pkg-y"]);
		assert.deepEqual(match("*-*-*"), ["x-pkg-y"]);
		assert.deepEqual(match("pkg"), ["pkg"]);
		assert.deepEqual(match("a.b"), ["a.b"]);
		assert.deepEqual(match("a*b"), ["a.b"]);
		assert.deepEqual(match("a+b"), []);
		assert.deepEqual(match("*"), [...dirs].sort());
	});

	it("reads at most 64 patterns", () => {
		const children = {};
		for (let i = 0; i < 70; i++) {
			children[`p${i}/package.json`] = { name: `p${i}`, version: "1.0.0" };
		}
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				workspaces: Array.from({ length: 70 }, (_, i) => `p${i}`),
			},
			"package-lock.json": "{}\n",
			"yarn.lock": YARN_HEADER,
			...children,
		});
		const p = prepared(proj, "npm");
		assert.equal(p.manifest.workspaces.length, 64);
		assert.ok(p.manifest.workspaces.includes("p63"));
		assert.ok(!p.manifest.workspaces.includes("p64"));
		// yarn's counts depend on the workspaces, so it is told what happened.
		assert.equal(prepared(proj, "yarn").partial, true);
	});

	it("reads a pattern of at most 8 segments", () => {
		// Both patterns match a directory five levels down, because each `**`
		// can stand for nothing. The one with nine segments is not read.
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				workspaces: ["a/**/b/**/c/**/d/**/nine", "a/**/b/**/c/**/d/eight"],
			},
			"yarn.lock": YARN_HEADER,
			"a/b/c/d/nine/package.json": { name: "nine", version: "1.0.0" },
			"a/b/c/d/eight/package.json": { name: "eight", version: "1.0.0" },
		});
		const p = prepared(proj, "yarn");
		assert.deepEqual(p.manifest.workspaces, ["a/b/c/d/eight"]);
		assert.equal(p.partial, true);
		assert.match(p.reason, /some workspace packages/);
	});

	it("stops at a shared visit budget", () => {
		// Each `**/<name>` pattern visits every directory twice. 1,100
		// directories and 12 patterns ask for about 26,000 visits; the budget is
		// 20,000 for all patterns together, so the last ones find nothing.
		const files = {};
		for (let i = 0; i < 10; i++) {
			for (let j = 0; j < 109; j++) files[`t${i}/n${j}/keep`] = "";
		}
		for (let k = 0; k < 12; k++) {
			files[`t0/n0/pkg${k}/package.json`] = {
				name: `pkg${k}`,
				version: "1.0.0",
			};
		}
		const proj = makeProject({
			"package.json": {
				name: "root",
				version: "1.0.0",
				workspaces: Array.from({ length: 12 }, (_, k) => `**/pkg${k}`),
			},
			"package-lock.json": "{}\n",
			"yarn.lock": YARN_HEADER,
			...files,
		});
		const { value, ms } = timed(() => prepared(proj, "yarn"));
		assert.ok(value.manifest.workspaces.includes("t0/n0/pkg0"));
		assert.ok(!value.manifest.workspaces.includes("t0/n0/pkg11"));
		assert.equal(value.partial, true);
		assert.match(value.reason, /some workspace packages/);
		assert.ok(ms < 5000, `expansion took ${ms} ms`);
	});
});

describe("audit results: three states, never a bare string", () => {
	it("parseAuditCounts reads the npm, pnpm and yarn report shapes", () => {
		const doc = JSON.stringify({
			metadata: {
				vulnerabilities: { info: 0, low: 1, moderate: 2, high: 3, critical: 4 },
			},
		});
		assert.deepEqual(parseAuditCounts("npm", doc), { critical: 4, high: 3 });
		assert.deepEqual(parseAuditCounts("pnpm", doc), { critical: 4, high: 3 });
		const lines = [
			JSON.stringify({ type: "auditAdvisory", data: { advisory: {} } }),
			JSON.stringify({
				type: "auditSummary",
				data: { vulnerabilities: { high: 5, critical: 0 } },
			}),
			"",
		].join("\n");
		assert.deepEqual(parseAuditCounts("yarn", lines), { critical: 0, high: 5 });
		assert.deepEqual(
			parseAuditCounts(
				"npm",
				JSON.stringify({
					metadata: { vulnerabilities: { critical: 0, high: 0 } },
				}),
			),
			{ critical: 0, high: 0 },
		);
	});

	it("parseAuditCounts returns null, not zeros, without a count object", () => {
		const errorReport = JSON.stringify({
			error: { code: "EDUPLICATEWORKSPACE", summary: "must not have ..." },
		});
		for (const [manager, output] of [
			["npm", ""],
			["npm", null],
			["npm", "<html>502 Bad Gateway</html>"],
			["npm", errorReport],
			["npm", "{}"],
			["npm", JSON.stringify({ metadata: {} })],
			["npm", JSON.stringify({ metadata: { vulnerabilities: {} } })],
			[
				"npm",
				JSON.stringify({
					metadata: { vulnerabilities: { critical: "0", high: "0" } },
				}),
			],
			[
				"npm",
				JSON.stringify({
					metadata: { vulnerabilities: { critical: -1, high: 0 } },
				}),
			],
			[
				"pnpm",
				JSON.stringify({ error: { code: "ERR_PNPM_AUDIT_NO_LOCKFILE" } }),
			],
			["yarn", ""],
			["yarn", `${JSON.stringify({ type: "error", data: "boom" })}\n`],
			["yarn", `${JSON.stringify({ type: "auditSummary", data: {} })}\n`],
			["yarn", '{"type":"auditSummary","data":\n'],
		]) {
			assert.equal(
				parseAuditCounts(manager, output),
				null,
				`${manager}: ${output}`,
			);
		}
	});

	it("runIsolatedAudit reports a skip without starting anything", () => {
		const proj = makeProject({
			"package.json": { name: "p" },
			"package-lock.json": "{}\n",
			".npmrc": "registry=https://npm.corp.test/\n",
		});
		const r = runIsolatedAudit(proj, "npm");
		assert.deepEqual(Object.keys(r).sort(), [
			"critical",
			"high",
			"partial",
			"reason",
			"status",
		]);
		assert.equal(r.status, "skipped");
		assert.equal(r.critical, null);
		assert.equal(r.high, null);
		assert.match(r.reason, /default registry/);
		assert.equal(runIsolatedAudit(proj, "bun").status, "failed");
	});

	it("runIsolatedAudit fails, and leaves nothing behind, when the tool is not installed", () => {
		const proj = makeProject({
			"package.json": { name: "p" },
			"package-lock.json": "{}\n",
		});
		const tempRoot = join(dirname(proj), "temp-root");
		const emptyBin = join(dirname(proj), "empty-bin");
		mkdirSync(tempRoot);
		mkdirSync(emptyBin);
		const names = ["PATH", "Path"];
		const saved = names.map((n) => process.env[n]);
		for (const n of names) delete process.env[n];
		process.env.PATH = emptyBin;
		let r;
		try {
			r = withTempRoot(tempRoot, () => runIsolatedAudit(proj, "npm"));
		} finally {
			delete process.env.PATH;
			names.forEach((n, i) => {
				if (saved[i] !== undefined) process.env[n] = saved[i];
			});
		}
		assert.equal(r.status, "failed");
		assert.match(r.reason, /npm was not found on PATH/);
		assert.equal(r.critical, null);
		assert.deepEqual(readdirSync(tempRoot), []);
	});

	it("words a run without a report the same way for both callers", () => {
		assert.equal(
			auditNotRunText({ status: "skipped", reason: "yarn.lock was not found" }),
			"not run: yarn.lock was not found",
		);
		assert.equal(
			auditNotRunText({ status: "failed", reason: "" }),
			"not run: no reason given",
		);
	});
});

describe("audit target: which lockfile, by the regular-file rule", () => {
	it("takes the first lockfile present in the order npm, yarn, pnpm", () => {
		const all = {
			"package-lock.json": "{}\n",
			"yarn.lock": YARN_HEADER,
			"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
		};
		const pick = (...names) =>
			auditTarget(
				makeProject(Object.fromEntries(names.map((n) => [n, all[n]]))),
			);
		assert.equal(
			pick("package-lock.json", "yarn.lock", "pnpm-lock.yaml").manager,
			"npm",
		);
		assert.equal(pick("yarn.lock", "pnpm-lock.yaml").manager, "yarn");
		assert.equal(pick("pnpm-lock.yaml").manager, "pnpm");
		assert.equal(pick(), null);
	});

	it("identifies the lockfile by the hash of its bytes", () => {
		const body = '{"lockfileVersion":3}\n';
		const target = auditTarget(makeProject({ "package-lock.json": body }));
		assert.deepEqual(target, {
			manager: "npm",
			lockName: "package-lock.json",
			lockHash: createHash("sha256").update(body).digest("hex"),
		});
	});

	it("reports a lockfile that is a directory instead of hashing it", () => {
		const target = auditTarget(
			makeProject({ "package-lock.json/keep": "", "yarn.lock": YARN_HEADER }),
		);
		assert.equal(target.manager, "npm");
		assert.match(target.reason, /not a regular file/);
		assert.equal(target.lockHash, undefined);
	});
});

// ─── End to end, with a stand-in package manager ───
//
// The audit must never run a package manager inside the project: yarn runs the
// script named by yarn-path / yarnPath, pnpm loads .pnpmfile.cjs, and a
// manifest can pin another package-manager version. These tests put a stand-in
// package manager first on PATH and record what it was shown.
describe("dependency-audit runs the package manager in isolation", {
	skip: !POSIX,
}, () => {
	// Records where it ran and what it could see, then answers like an audit
	// that found something: a JSON report on stdout and exit code 1.
	const FAKE_PM = [
		"#!/bin/sh",
		// npm is first asked where its global configuration is.
		'[ "$1" = config ] && { printf "%s\\n" "$BADI_TEST_GLOBALRC"; exit 0; }',
		"{",
		'  echo "cwd=$(pwd -P)"',
		'  echo "args=$*"',
		'  echo "yarn_ignore_path=$YARN_IGNORE_PATH"',
		'  echo "corepack_project_spec=$COREPACK_ENABLE_PROJECT_SPEC"',
		'  echo "ignore_pnpmfile=$npm_config_ignore_pnpmfile"',
		'  echo "globalconfig=$npm_config_globalconfig"',
		"  echo \"files=$(find . -type f | LC_ALL=C sort | tr '\\n' ' ')\"",
		'} > "$BADI_TEST_OUT"',
		'cp package.json "$BADI_TEST_OUT.manifest" 2>/dev/null',
		'[ -f pnpm-workspace.yaml ] && cp pnpm-workspace.yaml "$BADI_TEST_OUT.workspace"',
		'find . -mindepth 2 -name package.json -exec cat {} + > "$BADI_TEST_OUT.children" 2>/dev/null',
		'[ -n "$BADI_TEST_SLEEP" ] && sleep "$BADI_TEST_SLEEP"',
		'cat "$BADI_TEST_REPLY"',
		"exit 1",
		"",
	].join("\n");

	/** A scratch machine: stand-in tools, config dir and temp root of its own. */
	function newSandbox() {
		const tmp = mkdtempSync(join(tmpdir(), "badi-audit-iso-"));
		scratchDirs.push(tmp);
		const sb = {
			tmp,
			bin: join(tmp, "bin"),
			xdg: join(tmp, "xdg"),
			tempRoot: join(tmp, "temp-root"),
			auditParent: join(tmp, "xdg", "badi", "audit-tmp"),
			cacheFile: join(tmp, "xdg", "badi", "dep-audit-cache.json"),
			projects: 0,
		};
		mkdirSync(sb.bin);
		mkdirSync(sb.tempRoot);
		for (const name of ["npm", "yarn", "pnpm"]) {
			writeFileSync(join(sb.bin, name), FAKE_PM);
			chmodSync(join(sb.bin, name), 0o755);
		}
		return sb;
	}

	/** Audit directories that are there now, in either place they can be. */
	const auditDirs = (sb) =>
		[sb.auditParent, sb.tempRoot].flatMap((dir) =>
			existsSync(dir)
				? readdirSync(dir)
						.filter((n) => n.startsWith("badi-audit-"))
						.map((n) => join(dir, n))
				: [],
		);

	function addProject(sb, files, setup) {
		const proj = join(sb.tmp, `proj-${++sb.projects}`);
		mkdirSync(proj);
		spawnSync("git", ["init", "-q"], { cwd: proj });
		for (const [rel, body] of Object.entries(files)) {
			mkdirSync(dirname(join(proj, rel)), { recursive: true });
			writeFileSync(
				join(proj, rel),
				typeof body === "string" ? body : JSON.stringify(body),
			);
		}
		if (setup) setup({ tmp: sb.tmp, proj });
		return proj;
	}

	function hookEnv(sb, proj, reply, extra = {}) {
		const out = join(sb.tmp, `seen-${proj.split("-").pop()}`);
		const replyFile = `${out}.reply`;
		writeFileSync(replyFile, reply);
		const env = sandboxEnv({
			PATH: `${sb.bin}:${SAFE_PATH}`,
			XDG_CONFIG_HOME: sb.xdg,
			TMPDIR: sb.tempRoot,
			BADI_TEST_OUT: out,
			BADI_TEST_REPLY: replyFile,
			BADI_TEST_GLOBALRC: "/machine/etc/npmrc",
			BADI_NO_DEP_AUDIT: "",
			...extra,
		});
		// The stand-in reports this one back; it must come from the hook alone.
		delete env.npm_config_ignore_pnpmfile;
		delete env.npm_config_globalconfig;
		return { out, env };
	}

	const readCacheFile = (sb) =>
		existsSync(sb.cacheFile)
			? JSON.parse(readFileSync(sb.cacheFile, "utf-8"))
			: null;

	/** One session start in `proj`; what the stand-in saw and what was kept. */
	function runIn(sb, proj, reply, extra) {
		const { out, env } = hookEnv(sb, proj, reply, extra);
		for (const suffix of ["", ".manifest", ".workspace", ".children"]) {
			rmSync(out + suffix, { force: true });
		}
		const r = spawnSync(
			process.execPath,
			[join(HOOKS_DIR, "dependency-audit.mjs")],
			{ input: "{}", encoding: "utf-8", timeout: 20000, cwd: proj, env },
		);
		const seen = {};
		if (existsSync(out)) {
			for (const line of readFileSync(out, "utf-8").split("\n")) {
				const i = line.indexOf("=");
				if (i > 0) seen[line.slice(0, i)] = line.slice(i + 1).trim();
			}
		}
		const read = (file) =>
			existsSync(file) ? readFileSync(file, "utf-8") : null;
		const projReal = realpathSync(proj);
		const cacheFile = readCacheFile(sb);
		return {
			r,
			invoked: existsSync(out),
			seen,
			manifest: read(`${out}.manifest`) && JSON.parse(read(`${out}.manifest`)),
			workspace: read(`${out}.workspace`),
			children: read(`${out}.children`),
			cacheFile,
			// The entry of this project; null when nothing was recorded for it.
			cache: cacheFile?.projects?.[projReal] ?? null,
			log: read(join(proj, ".claude", "logs", "dependency-audit.md")) || "",
			message: r.stdout.trim() ? JSON.parse(r.stdout.trim()) : null,
			projReal,
			left: auditDirs(sb),
			auditParent: sb.auditParent,
		};
	}

	function runAudit(files, reply, setup, extra) {
		const sb = newSandbox();
		return runIn(sb, addProject(sb, files, setup), reply, extra);
	}

	/** Move a project's cache entry into the past. */
	function ageEntry(sb, projReal, ms) {
		const data = readCacheFile(sb);
		data.projects[projReal].lastCheck = new Date(Date.now() - ms)
			.toISOString()
			.replace(/\.\d{3}Z$/, "Z");
		writeFileSync(sb.cacheFile, JSON.stringify(data));
	}

	const HOUR = 3600 * 1000;
	const NPM_REPORT = JSON.stringify({
		metadata: { vulnerabilities: { critical: 2, high: 3 } },
	});
	const CLEAN_REPORT = JSON.stringify({
		metadata: { vulnerabilities: { critical: 0, high: 0 } },
	});
	const NPM_PROJECT = {
		"package.json": { name: "p", version: "1.0.0" },
		"package-lock.json": "{}\n",
	};

	it("npm: sees only the lockfile and a dependency-only manifest", () => {
		const t = runAudit(
			{
				"package.json": {
					name: "p",
					version: "1.2.3",
					scripts: { preinstall: "node repo-script.js" },
					packageManager: "npm@99.0.0",
					dependencies: { left: "1.0.0" },
					devDependencies: { right: "^2.0.0" },
				},
				"package-lock.json": "{}\n",
				"repo-script.js": "throw new Error('must never run')\n",
				".npmrc": [
					"registry=https://registry.npmjs.org/",
					"@acme:registry=https://npm.acme.test/",
					AUTH_LINE,
					"onload-script=./repo-script.js",
					"node-options=--require ./repo-script.js",
					"pnpmfile=./repo-script.js",
					"strict-ssl=false",
					"",
				].join("\n"),
			},
			NPM_REPORT,
		);
		assert.equal(t.r.status, 0);
		assert.ok(t.invoked, "the package manager should have been run");
		// The audit directory is the project, whatever its parents hold, and the
		// machine's own global npmrc stays in force.
		assert.equal(t.seen.args, "audit --json --prefix .");
		assert.equal(t.seen.globalconfig, "/machine/etc/npmrc");
		assert.equal(dirname(t.seen.cwd), realpathSync(t.auditParent));
		assert.notEqual(t.seen.cwd, t.projReal);
		assert.ok(
			!t.seen.cwd.startsWith(`${t.projReal}/`),
			"audit ran inside the project",
		);
		// No .npmrc: not one line of project configuration reaches the tool.
		assert.equal(t.seen.files, "./package-lock.json ./package.json");
		assert.deepEqual(Object.keys(t.manifest).sort(), [
			"dependencies",
			"devDependencies",
			"name",
			"private",
			"version",
		]);
		assert.deepEqual(t.manifest.dependencies, { left: "1.0.0" });
		assert.equal(t.seen.yarn_ignore_path, "1");
		assert.equal(t.seen.corepack_project_spec, "0");
		// npm warns about env config keys it does not know.
		assert.equal(t.seen.ignore_pnpmfile, "");
		assert.deepEqual(t.left, [], "temp dir must be removed");
	});

	it("reports findings even though the audit tool exits non-zero", () => {
		const t = runAudit(NPM_PROJECT, NPM_REPORT);
		assert.equal(t.cacheFile.version, 2);
		assert.equal(t.cache.status, "ran");
		assert.equal(t.cache.critical, 2);
		assert.equal(t.cache.high, 3);
		assert.equal(t.cache.manager, "npm");
		assert.equal(t.message.hookSpecificOutput.hookEventName, "SessionStart");
		const text = t.message.hookSpecificOutput.additionalContext;
		assert.match(text, /2 critical \/ 3 high advisories/);
		assert.match(text, /npm, checked on an isolated copy outside the project/);
		assert.match(text, /Ask the user before running a package-manager command/);
		// The agent is told what was found, never which command to run: started
		// in the project, a package manager loads what the isolation keeps out.
		assert.doesNotMatch(text, /`|audit fix|npm audit/);
		assert.match(t.log, /\| npm \| Critical: 2 \| High: 3$/m);
	});

	it("npm: no audit when it does not say where its global npmrc is", () => {
		// With --prefix npm would miss a registry set there, and the package
		// names would go to the public one.
		for (const answer of ["", "undefined"]) {
			const t = runAudit(NPM_PROJECT, NPM_REPORT, undefined, {
				BADI_TEST_GLOBALRC: answer,
			});
			assert.equal(t.invoked, false);
			assert.equal(t.cache.status, "failed");
			assert.match(t.log, /not run: npm did not say where its global/);
			assert.deepEqual(t.left, []);
		}
	});

	it("yarn: a lockfile that is not closed never starts yarn", () => {
		const t = runAudit(
			{
				"package.json": { name: "p", version: "1.0.0" },
				"yarn.lock": `${YARN_HEADER}left@^1.0.0:\n  version "1.0.0"\n`,
			},
			CLEAN_REPORT,
		);
		assert.equal(t.invoked, false);
		assert.equal(t.cacheFile, null);
		assert.match(
			t.log,
			/\| yarn \| not run: yarn\.lock line 5 has no "resolved" line/,
		);
	});

	it("yarn: copies reduced workspace manifests, never the rc files", () => {
		const t = runAudit(
			{
				"package.json": {
					name: "root",
					version: "1.0.0",
					private: true,
					workspaces: ["packages/*", "tools/cli", "../outside/*"],
					resolutions: { left: "1.0.1" },
					packageManager: "yarn@4.0.0",
				},
				"yarn.lock": yarnLock("left@1.0.0, left@1.0.1:"),
				"packages/a/package.json": {
					name: "a",
					version: "1.0.0",
					scripts: { postinstall: "node ../../repo-script.js" },
					dependencies: { left: "1.0.0", fetched: "https://host.test/f.tgz" },
				},
				"packages/not-a-package/readme.md": "x\n",
				"tools/cli/package.json": { name: "cli", version: "0.1.0" },
				"repo-script.js": "throw new Error('must never run')\n",
				".yarnrc": 'yarn-path "./repo-script.js"\n',
				".yarnrc.yml": "yarnPath: ./repo-script.js\n",
			},
			`${JSON.stringify({ type: "auditSummary", data: { vulnerabilities: { critical: 0, high: 4 } } })}\n`,
			({ tmp }) => {
				mkdirSync(join(tmp, "outside", "x"), { recursive: true });
				writeFileSync(
					join(tmp, "outside", "x", "package.json"),
					'{"name":"outside-x","version":"1.0.0"}',
				);
			},
		);
		assert.ok(t.invoked);
		assert.equal(
			t.seen.files,
			"./package.json ./packages/a/package.json ./tools/cli/package.json ./yarn.lock",
		);
		assert.equal(t.seen.args, "audit --json");
		assert.equal(t.seen.yarn_ignore_path, "1");
		assert.equal(t.seen.corepack_project_spec, "0");
		assert.equal(t.seen.ignore_pnpmfile, "");
		assert.deepEqual(t.manifest.workspaces, ["packages/a", "tools/cli"]);
		assert.deepEqual(t.manifest.resolutions, { left: "1.0.1" });
		assert.equal(t.manifest.packageManager, undefined);
		assert.doesNotMatch(t.children, /postinstall|scripts|outside-x|host\.test/);
		assert.match(t.children, /"name":"a"/);
		assert.equal(t.cache.high, 4);
		// High only: a message with the right event name, and no incident line.
		assert.equal(t.message.hookSpecificOutput.hookEventName, "SessionStart");
		assert.match(
			t.message.hookSpecificOutput.additionalContext,
			/0 critical \/ 4 high advisories .*part of the project was left out/,
		);
		// What was left out is in the log line: the unpinned URL dependency and
		// the workspace pattern that points outside the project.
		assert.match(
			t.log,
			/\| yarn \| Critical: 0 \| High: 4 \| partial \(left out: /,
		);
		assert.match(
			t.log,
			/1 dependency entry yarn cannot resolve from yarn\.lock alone/,
		);
		assert.match(t.log, /some workspace packages/);
	});

	it("pnpm: the pnpmfile and workspace settings stay behind", () => {
		const t = runAudit(
			{
				"package.json": {
					name: "p",
					version: "1.0.0",
					pnpm: { overrides: {} },
				},
				"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
				"pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
				".pnpmfile.cjs": "throw new Error('must never run')\n",
				".npmrc": "color=true\rpnpmfile=pnpm-lock.yaml\n",
			},
			NPM_REPORT,
		);
		assert.ok(t.invoked);
		assert.equal(
			t.seen.files,
			"./package.json ./pnpm-lock.yaml ./pnpm-workspace.yaml",
		);
		// The stub, not the project's file: it only marks the workspace root.
		assert.equal(t.workspace, "packages: []\n");
		assert.equal(t.manifest.pnpm, undefined);
		assert.equal(t.seen.ignore_pnpmfile, "true");
		assert.equal(t.seen.corepack_project_spec, "0");
		assert.equal(t.cache.critical, 2);
	});

	it("does not run anything when the lockfile is a symlink", () => {
		const t = runAudit(
			{ "package.json": { name: "p", version: "1.0.0" } },
			NPM_REPORT,
			({ tmp, proj }) => {
				writeFileSync(join(tmp, "elsewhere.json"), "{}\n");
				symlinkSync(
					join(tmp, "elsewhere.json"),
					join(proj, "package-lock.json"),
				);
			},
		);
		assert.equal(t.r.status, 0);
		assert.equal(t.invoked, false);
		// Not hashed, not cached, and above all not recorded as clean.
		assert.equal(t.cacheFile, null);
		assert.equal(t.message, null);
		assert.match(
			t.log,
			/\| npm \| not run: package-lock\.json is not a regular file/,
		);
	});

	it("a symlinked lockfile is reported even when another lockfile is real", () => {
		const t = runAudit(
			{
				"package.json": { name: "p", version: "1.0.0" },
				"yarn.lock": YARN_HEADER,
			},
			NPM_REPORT,
			({ tmp, proj }) => {
				writeFileSync(join(tmp, "elsewhere.json"), "{}\n");
				symlinkSync(
					join(tmp, "elsewhere.json"),
					join(proj, "package-lock.json"),
				);
			},
		);
		assert.equal(t.invoked, false);
		assert.equal(t.cacheFile, null);
		assert.match(t.log, /not run: package-lock\.json is not a regular file/);
	});

	it("a custom default registry: nothing runs and nothing is cached as clean", () => {
		const sb = newSandbox();
		const proj = addProject(sb, {
			...NPM_PROJECT,
			".npmrc": "color=true\rregistry=https://npm.corp.test/\n",
		});
		const first = runIn(sb, proj, CLEAN_REPORT);
		assert.equal(first.r.status, 0);
		assert.equal(first.invoked, false);
		assert.equal(first.cacheFile, null, "a skip is not cached at all");
		assert.equal(first.message, null);
		assert.match(
			first.log,
			/\| npm \| not run: the project \.npmrc sets the default registry to "npm\.corp\.test"/,
		);
		// Not cached, so the answer changes as soon as the project does.
		writeFileSync(join(proj, ".npmrc"), "color=true\n");
		const second = runIn(sb, proj, CLEAN_REPORT);
		assert.equal(second.invoked, true);
		assert.equal(second.cache.status, "ran");
	});

	for (const [label, reply, reason] of [
		[
			"an error report",
			JSON.stringify({
				error: {
					code: "EDUPLICATEWORKSPACE",
					summary: "must not have multiple workspaces with the same name",
				},
			}),
			/not run: EDUPLICATEWORKSPACE: must not have multiple workspaces/,
		],
		[
			"output that is not a report",
			"<html>502</html>\n",
			/not run: no parsable report/,
		],
		["no output", "", /not run: no parsable report/],
	]) {
		it(`a run that gave ${label} is not recorded as clean`, () => {
			const sb = newSandbox();
			const proj = addProject(sb, NPM_PROJECT);
			const first = runIn(sb, proj, reply);
			assert.equal(first.r.status, 0);
			assert.equal(first.invoked, true);
			assert.equal(first.cache.status, "failed");
			assert.equal(first.cache.critical, null);
			assert.equal(first.cache.high, null);
			assert.equal(first.message, null);
			assert.match(first.log, reason);
			assert.doesNotMatch(first.log, /Critical: 0/);
			assert.deepEqual(first.left, []);

			// Within the hour the tool is not started again...
			const soon = runIn(sb, proj, NPM_REPORT);
			assert.equal(soon.invoked, false);
			assert.equal(soon.cache.status, "failed");
			// ...after it, the audit is retried, and its findings are reported.
			ageEntry(sb, first.projReal, HOUR + 60_000);
			const later = runIn(sb, proj, NPM_REPORT);
			assert.equal(later.invoked, true);
			assert.equal(later.cache.status, "ran");
			assert.equal(later.cache.critical, 2);
			assert.match(
				later.message.hookSpecificOutput.additionalContext,
				/2 critical/,
			);
		});
	}

	it("a timeout is a failed run, and the directory is removed", () => {
		const sb = newSandbox();
		const proj = addProject(sb, NPM_PROJECT);
		const { env } = hookEnv(sb, proj, NPM_REPORT, { BADI_TEST_SLEEP: "5" });
		// The hook's own limit is 25 s; the runner is called directly here so
		// the test can use a short one.
		const script =
			`import { runIsolatedAudit } from ${JSON.stringify(pathToFileURL(join(HOOKS_DIR, "_util.mjs")).href)};` +
			'console.log(JSON.stringify(runIsolatedAudit(process.argv[1], "npm", 1000)));';
		const r = spawnSync(
			process.execPath,
			["--input-type=module", "-e", script, proj],
			{ encoding: "utf-8", timeout: 20000, env },
		);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(JSON.parse(r.stdout), {
			status: "failed",
			reason: "npm audit timed out after 1 s",
			critical: null,
			high: null,
			partial: false,
		});
		assert.deepEqual(auditDirs(sb), []);
	});

	it("keeps a report for a day and reruns when the lockfile changes", () => {
		const sb = newSandbox();
		const proj = addProject(sb, NPM_PROJECT);
		const first = runIn(sb, proj, CLEAN_REPORT);
		assert.equal(first.invoked, true);
		assert.deepEqual(
			{
				status: first.cache.status,
				critical: first.cache.critical,
				high: first.cache.high,
			},
			{ status: "ran", critical: 0, high: 0 },
		);
		assert.equal(first.message, null);
		assert.equal(runIn(sb, proj, NPM_REPORT).invoked, false);

		ageEntry(sb, first.projReal, 2 * HOUR);
		assert.equal(runIn(sb, proj, NPM_REPORT).invoked, false, "still fresh");
		ageEntry(sb, first.projReal, 25 * HOUR);
		assert.equal(runIn(sb, proj, CLEAN_REPORT).invoked, true, "a day old");

		writeFileSync(join(proj, "package-lock.json"), '{"changed":true}\n');
		const changed = runIn(sb, proj, CLEAN_REPORT);
		assert.equal(changed.invoked, true, "another lockfile");
		assert.notEqual(changed.cache.lockHash, first.cache.lockHash);
	});

	it("caches and throttles per project: a second project is still warned", () => {
		const sb = newSandbox();
		const a = addProject(sb, NPM_PROJECT);
		const b = addProject(sb, NPM_PROJECT);
		const first = runIn(sb, a, NPM_REPORT);
		assert.match(
			first.message.hookSpecificOutput.additionalContext,
			/2 critical/,
		);

		// Same lockfile bytes, same minute: with one shared entry this session
		// was a cache hit, and with one shared throttle it was silenced.
		const second = runIn(sb, b, NPM_REPORT);
		assert.equal(second.invoked, true);
		assert.match(
			second.message.hookSpecificOutput.additionalContext,
			/2 critical/,
		);
		assert.deepEqual(
			Object.keys(second.cacheFile.projects).sort(),
			[first.projReal, second.projReal].sort(),
		);
		assert.ok(second.cacheFile.projects[first.projReal].lastInjectedAt > 0);
		assert.ok(second.cache.lastInjectedAt > 0);

		// Back in the first project: its own entry is still good.
		const again = runIn(sb, a, NPM_REPORT);
		assert.equal(again.invoked, false);
		assert.equal(again.message, null);
	});

	it("repeats the message at most once an hour within one project", () => {
		const sb = newSandbox();
		const proj = addProject(sb, NPM_PROJECT);
		assert.ok(runIn(sb, proj, NPM_REPORT).message);
		writeFileSync(join(proj, "package-lock.json"), '{"changed":1}\n');
		const soon = runIn(sb, proj, NPM_REPORT);
		assert.equal(soon.invoked, true);
		assert.equal(soon.message, null, "a second message within the hour");
		assert.equal(soon.cache.critical, 2);

		const data = readCacheFile(sb);
		data.projects[soon.projReal].lastInjectedAt = Date.now() - HOUR - 60_000;
		writeFileSync(sb.cacheFile, JSON.stringify(data));
		writeFileSync(join(proj, "package-lock.json"), '{"changed":2}\n');
		assert.ok(runIn(sb, proj, NPM_REPORT).message, "an hour later");
	});

	it("reads a cache file in the old single-entry shape as empty", () => {
		const sb = newSandbox();
		const proj = addProject(sb, NPM_PROJECT);
		mkdirSync(dirname(sb.cacheFile), { recursive: true });
		// What the hook wrote before: one entry for every project, here fresh,
		// for this very lockfile, with the message throttle just used.
		writeFileSync(
			sb.cacheFile,
			JSON.stringify({
				lastCheck: new Date().toISOString(),
				lockHash: auditTarget(proj).lockHash,
				critical: 0,
				high: 0,
				manager: "npm",
				lastInjectedAt: Date.now(),
			}),
		);
		const t = runIn(sb, proj, NPM_REPORT);
		assert.equal(t.invoked, true);
		assert.ok(t.message, "the old global throttle must not apply");
		assert.deepEqual(Object.keys(t.cacheFile), ["version", "projects"]);
		assert.deepEqual(Object.keys(t.cacheFile.projects), [t.projReal]);
	});

	it("drops entries older than 30 days when it writes", () => {
		const sb = newSandbox();
		const proj = addProject(sb, NPM_PROJECT);
		const daysAgo = (n) => new Date(Date.now() - n * 24 * HOUR).toISOString();
		const entry = (lastCheck) => ({
			lastCheck,
			lockHash: "x",
			critical: 0,
			high: 0,
			manager: "npm",
			status: "ran",
			lastInjectedAt: 0,
		});
		mkdirSync(dirname(sb.cacheFile), { recursive: true });
		writeFileSync(
			sb.cacheFile,
			JSON.stringify({
				version: 2,
				projects: {
					"/projects/recent": entry(daysAgo(29)),
					"/projects/old": entry(daysAgo(31)),
					"/projects/undated": entry("not a date"),
				},
			}),
		);
		const t = runIn(sb, proj, CLEAN_REPORT);
		assert.deepEqual(
			Object.keys(t.cacheFile.projects).sort(),
			["/projects/recent", t.projReal].sort(),
		);
	});

	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
		it(`removes the audit directory when the hook gets ${signal}`, async () => {
			const sb = newSandbox();
			const proj = addProject(sb, NPM_PROJECT);
			const { out, env } = hookEnv(sb, proj, NPM_REPORT, {
				BADI_TEST_SLEEP: "2",
			});
			const child = spawn(
				process.execPath,
				[join(HOOKS_DIR, "dependency-audit.mjs")],
				{ cwd: proj, env, stdio: ["pipe", "ignore", "ignore"] },
			);
			child.stdin.end("{}");
			const exited = new Promise((done) => child.on("exit", done));
			// Wait until the stand-in tool is running inside the audit directory.
			const deadline = Date.now() + 10_000;
			while (!existsSync(out) && Date.now() < deadline) {
				await new Promise((next) => setTimeout(next, 25));
			}
			assert.ok(existsSync(out), "the stand-in package manager never started");
			assert.equal(auditDirs(sb).length, 1);
			child.kill(signal);
			await exited;
			assert.deepEqual(
				auditDirs(sb),
				[],
				"a stopped hook must not leave its copy of the lockfile behind",
			);
		});
	}
});
