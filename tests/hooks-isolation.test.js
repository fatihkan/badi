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
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = resolve(__dirname, "../.claude/hooks");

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
					env: { ...process.env, BADI_NO_DEP_AUDIT: "1", XDG_CONFIG_HOME: xdg },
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

// The audit must never run a package manager inside the project: yarn runs the
// script named by yarn-path / yarnPath, pnpm loads .pnpmfile.cjs, and a
// manifest can pin another package-manager version. These tests put a stand-in
// package manager first on PATH and record what it was shown.
describe("dependency-audit runs the package manager in isolation", {
	skip: process.platform === "win32",
}, () => {
	// Records where it ran and what it could see, then answers like an audit
	// that found something: a JSON report on stdout and exit code 1.
	const FAKE_PM = [
		"#!/bin/sh",
		"{",
		'  echo "cwd=$(pwd -P)"',
		'  echo "args=$*"',
		'  echo "yarn_ignore_path=$YARN_IGNORE_PATH"',
		"  echo \"files=$(find . -type f | LC_ALL=C sort | tr '\\n' ' ')\"",
		'} > "$BADI_TEST_OUT"',
		'cp package.json "$BADI_TEST_OUT.manifest" 2>/dev/null',
		'[ -f .npmrc ] && cp .npmrc "$BADI_TEST_OUT.npmrc"',
		'find . -mindepth 2 -name package.json -exec cat {} + > "$BADI_TEST_OUT.children" 2>/dev/null',
		'cat "$BADI_TEST_REPLY"',
		"exit 1",
		"",
	].join("\n");

	function runAudit(files, reply, setup) {
		const tmp = mkdtempSync(join(tmpdir(), "badi-audit-iso-"));
		const proj = join(tmp, "proj");
		const bin = join(tmp, "bin");
		mkdirSync(proj);
		mkdirSync(bin);
		spawnSync("git", ["init", "-q"], { cwd: proj });
		for (const name of ["npm", "yarn", "pnpm"]) {
			writeFileSync(join(bin, name), FAKE_PM);
			chmodSync(join(bin, name), 0o755);
		}
		for (const [rel, body] of Object.entries(files)) {
			mkdirSync(dirname(join(proj, rel)), { recursive: true });
			writeFileSync(
				join(proj, rel),
				typeof body === "string" ? body : JSON.stringify(body),
			);
		}
		if (setup) setup({ tmp, proj });
		const out = join(tmp, "seen");
		const replyFile = join(tmp, "reply");
		writeFileSync(replyFile, reply);
		const xdg = join(tmp, "xdg");
		const r = spawnSync(
			process.execPath,
			[join(HOOKS_DIR, "dependency-audit.mjs")],
			{
				input: "{}",
				encoding: "utf-8",
				timeout: 20000,
				cwd: proj,
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					XDG_CONFIG_HOME: xdg,
					BADI_TEST_OUT: out,
					BADI_TEST_REPLY: replyFile,
					BADI_NO_DEP_AUDIT: "",
				},
			},
		);
		const seen = {};
		if (existsSync(out)) {
			for (const line of readFileSync(out, "utf-8").split("\n")) {
				const i = line.indexOf("=");
				if (i > 0) seen[line.slice(0, i)] = line.slice(i + 1).trim();
			}
		}
		const read = (suffix) =>
			existsSync(out + suffix) ? readFileSync(out + suffix, "utf-8") : null;
		const cacheFile = join(xdg, "badi", "dep-audit-cache.json");
		const result = {
			r,
			invoked: existsSync(out),
			seen,
			manifest: read(".manifest") && JSON.parse(read(".manifest")),
			npmrc: read(".npmrc"),
			children: read(".children"),
			cache: existsSync(cacheFile)
				? JSON.parse(readFileSync(cacheFile, "utf-8"))
				: null,
			projReal: realpathSync(proj),
			auditDirStillExists: seen.cwd ? existsSync(seen.cwd) : null,
		};
		rmSync(tmp, { recursive: true, force: true });
		return result;
	}

	// An auth line as projects write it: the token is an env reference.
	const AUTH_LINE = ["//npm.acme.test/:_authToken=$", "{NPM_TOKEN}"].join("");

	const NPM_REPORT = JSON.stringify({
		metadata: { vulnerabilities: { critical: 2, high: 3 } },
	});

	it("npm: sees only the lockfile, a dependency-only manifest and registry lines", () => {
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
					"registry=https://registry.example.test/",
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
		assert.equal(t.seen.args, "audit --json");
		assert.notEqual(t.seen.cwd, t.projReal);
		assert.ok(
			!t.seen.cwd.startsWith(`${t.projReal}/`),
			"audit ran inside the project",
		);
		assert.equal(t.seen.files, "./.npmrc ./package-lock.json ./package.json");
		assert.deepEqual(Object.keys(t.manifest).sort(), [
			"dependencies",
			"devDependencies",
			"name",
			"private",
			"version",
		]);
		assert.deepEqual(t.manifest.dependencies, { left: "1.0.0" });
		assert.deepEqual(t.npmrc.trim().split("\n"), [
			"registry=https://registry.example.test/",
			"@acme:registry=https://npm.acme.test/",
			AUTH_LINE,
		]);
		assert.equal(t.auditDirStillExists, false, "temp dir must be removed");
	});

	it("reports findings even though the audit tool exits non-zero", () => {
		const t = runAudit(
			{
				"package.json": { name: "p", version: "1.0.0" },
				"package-lock.json": "{}\n",
			},
			NPM_REPORT,
		);
		assert.equal(t.cache.critical, 2);
		assert.equal(t.cache.high, 3);
		const msg = JSON.parse(t.r.stdout.trim());
		assert.equal(msg.hookSpecificOutput.hookEventName, "SessionStart");
		assert.match(msg.hookSpecificOutput.additionalContext, /2 critical/);
	});

	it("yarn: copies reduced workspace manifests, never the rc files", () => {
		const t = runAudit(
			{
				"package.json": {
					name: "root",
					private: true,
					workspaces: ["packages/*", "tools/cli", "../outside/*"],
					resolutions: { left: "1.0.1" },
					packageManager: "yarn@4.0.0",
				},
				"yarn.lock": "# yarn lockfile v1\n",
				"packages/a/package.json": {
					name: "a",
					version: "1.0.0",
					scripts: { postinstall: "node ../../repo-script.js" },
					dependencies: { left: "1.0.0" },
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
		assert.equal(t.seen.yarn_ignore_path, "1");
		assert.deepEqual(t.manifest.workspaces, ["packages/a", "tools/cli"]);
		assert.deepEqual(t.manifest.resolutions, { left: "1.0.1" });
		assert.equal(t.manifest.packageManager, undefined);
		assert.doesNotMatch(t.children, /postinstall|scripts|outside-x/);
		assert.match(t.children, /"name":"a"/);
		assert.equal(t.cache.high, 4);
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
			},
			NPM_REPORT,
		);
		assert.ok(t.invoked);
		assert.equal(t.seen.files, "./package.json ./pnpm-lock.yaml");
		assert.equal(t.manifest.pnpm, undefined);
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
		assert.equal(t.cache.critical, 0);
	});
});
