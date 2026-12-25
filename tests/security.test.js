// `badi security` command tests (v1.31.0+).
//
// 4 subcommands: baseline / triage / pipeline / init --ci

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
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BADI = resolve(__dirname, "..", "bin", "badi.js");

// The CLI is never run against the developer's real home, config or state.
const SANDBOX = mkdtempSync(join(tmpdir(), "badi-sec-env-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

// The few programs the CLI and the stand-ins below call, and nothing else: no
// real package manager or scheduler can be reached through this PATH.
const POSIX = process.platform !== "win32";
const SAFE_BIN = join(SANDBOX, "bin");
mkdirSync(SAFE_BIN);
if (POSIX) {
	const dirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
	for (const name of ["git", "sh", "cat", "find", "sort", "tr"]) {
		const dir = dirs.find((d) => existsSync(join(d, name)));
		if (dir) symlinkSync(join(dir, name), join(SAFE_BIN, name));
	}
}
const SAFE_PATH = POSIX ? SAFE_BIN : process.env.PATH;

function sandboxEnv(extra = {}) {
	return {
		...process.env,
		PATH: SAFE_PATH,
		HOME: join(SANDBOX, "home"),
		USERPROFILE: join(SANDBOX, "home"),
		XDG_CONFIG_HOME: join(SANDBOX, "xdg"),
		BADI_STATE_HOME: join(SANDBOX, "state"),
		BADI_NO_UPDATE_NOTIFIER: "1",
		BADI_TELEMETRY: "off",
		...extra,
	};
}

function runBadi(args, opts = {}) {
	return spawnSync(process.execPath, [BADI, ...args], {
		encoding: "utf-8",
		timeout: 30_000,
		env: sandboxEnv(),
		...opts,
	});
}

describe("badi security command", () => {
	it("badi security --help works, lists 4 subcommands", () => {
		const r = runBadi(["security", "--help"]);
		assert.equal(r.status, 0);
		assert.match(r.stdout, /baseline/);
		assert.match(r.stdout, /triage/);
		assert.match(r.stdout, /pipeline/);
		assert.match(r.stdout, /init/);
		assert.match(r.stdout, /security-review/);
	});

	it("badi security unknown subcommand exits 1", () => {
		const r = runBadi(["security", "foobar"]);
		assert.equal(r.status, 1);
	});

	it("badi security init --ci writes scaffold workflow", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-init-"));
		try {
			const r = runBadi(["security", "init", "--ci"], { cwd: tmp });
			assert.equal(r.status, 0, `stderr: ${r.stderr}`);
			const wf = join(tmp, ".github", "workflows", "security-review.yml");
			assert.ok(existsSync(wf), "scaffold file was not created");
			// Verify the workflow content
			const body = readFileSync(wf, "utf-8");
			assert.match(body, /permissions:/);
			assert.match(body, /anthropics\/claude-code-security-review/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security init --ci errors if it already exists", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-init2-"));
		try {
			const wfDir = join(tmp, ".github", "workflows");
			mkdirSync(wfDir, { recursive: true });
			writeFileSync(join(wfDir, "security-review.yml"), "# placeholder\n");

			const r = runBadi(["security", "init", "--ci"], { cwd: tmp });
			assert.equal(r.status, 1);
			assert.match(r.stderr, /Won't overwrite existing file/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security triage exits 1 when no report", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-triage-"));
		try {
			const r = runBadi(["security", "triage"], { cwd: tmp });
			assert.equal(r.status, 1);
			assert.match(r.stderr, /No report/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	// v1.31.0+ O1 hotfix: baseline integration test so the K1 bug does not come back.
	it("badi security baseline actually runs secret-scan (K1 regression)", () => {
		// Run baseline in a clean repo — it wants the secret-scan line, the npm audit
		// line, and the "No findings" message.
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-baseline-"));
		try {
			// Minimal project: secret-scan runs without package.json; audit is skipped
			writeFileSync(join(tmp, "README.md"), "# test\n");
			// Git init — for projectRoot detection
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });

			const r = runBadi(["security", "baseline"], { cwd: tmp });
			// secret-scan must run; if there is no audit lock it must skip
			assert.match(
				r.stdout,
				/\[1\/2\].*secret-scan/,
				`No secret-scan line. stdout: ${r.stdout.slice(0, 300)}`,
			);
			assert.match(r.stdout, /No secret findings|secret findings/);
			assert.match(r.stdout, /skipped.*no lock file/);
			// K1 regression check: it must not print that the secret-scan output could not be parsed
			assert.doesNotMatch(
				r.stderr,
				/secret-scan ciktisi parse edilemedi/,
				"K1 hotfix regression: the secret-scan parse error came back",
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	// v1.31.0+ K2 hotfix regression: word-boundary regex over-counting
	it("badi security triage must not produce 'below'/'follow'/'yellow' false positives", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-k2-"));
		try {
			const reportDir = join(tmp, "security-report");
			mkdirSync(reportDir, { recursive: true });
			// There should be a single "DUSUK" word, but "follow", "yellow", "below" are traps
			writeFileSync(
				join(reportDir, "SECURITY-REPORT.md"),
				"# Report\n\nThe following code is below threshold, yellow flag.\n\n## DUSUK style\n",
			);

			const r = runBadi(["security", "triage"], { cwd: tmp });
			// Heading-based count: should be exactly 1 DUSUK, never 4+
			assert.match(r.stdout, /Low.*1\b/, `K2 regression. stdout: ${r.stdout}`);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	// ─── pipeline (v1.34+) ───

	it("badi security pipeline: empty chain reports missing stages, exits 0", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-pipe1-"));
		try {
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });
			const r = runBadi(["security", "pipeline"], { cwd: tmp });
			assert.equal(r.status, 0, `stderr: ${r.stderr}`);
			assert.match(r.stdout, /VULN-FINDINGS\.json/);
			assert.match(r.stdout, /missing/);
			// THREAT_MODEL.md is the optional head — marked none, not missing
			assert.match(r.stdout, /THREAT_MODEL\.md.*\(optional\)/);
			assert.match(r.stdout, /Next:/);
			assert.match(r.stdout, /run security check/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security pipeline: findings present, triage missing → suggests verify stage", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-pipe2-"));
		try {
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });
			writeFileSync(join(tmp, "VULN-FINDINGS.json"), '{"findings":[]}');
			const r = runBadi(["security", "pipeline"], { cwd: tmp });
			assert.equal(r.status, 0);
			assert.match(r.stdout, /TRIAGE\.json.*missing|missing.*TRIAGE/s);
			assert.match(r.stdout, /verify stage/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security pipeline: downstream older than upstream is flagged stale", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-pipe3-"));
		try {
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });
			writeFileSync(join(tmp, "VULN-FINDINGS.json"), '{"findings":[]}');
			writeFileSync(join(tmp, "TRIAGE.json"), '{"findings":[]}');
			// Make TRIAGE.json 60s older than VULN-FINDINGS.json (deterministic mtimes)
			const now = Date.now() / 1000;
			utimesSync(join(tmp, "TRIAGE.json"), now - 60, now - 60);
			utimesSync(join(tmp, "VULN-FINDINGS.json"), now, now);
			const r = runBadi(["security", "pipeline"], { cwd: tmp });
			assert.equal(r.status, 0);
			assert.match(r.stdout, /stale/i);
			assert.match(r.stdout, /Re-run/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security pipeline: full fresh chain reports complete, no stale", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-pipe4-"));
		try {
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });
			const now = Date.now() / 1000;
			writeFileSync(join(tmp, "THREAT_MODEL.md"), "# Threat Model\n");
			writeFileSync(join(tmp, "VULN-FINDINGS.json"), '{"findings":[]}');
			writeFileSync(join(tmp, "TRIAGE.json"), '{"findings":[]}');
			// Explicit mtime order: head oldest → triage newest
			utimesSync(join(tmp, "THREAT_MODEL.md"), now - 120, now - 120);
			utimesSync(join(tmp, "VULN-FINDINGS.json"), now - 60, now - 60);
			utimesSync(join(tmp, "TRIAGE.json"), now, now);
			const r = runBadi(["security", "pipeline"], { cwd: tmp });
			assert.equal(r.status, 0);
			assert.doesNotMatch(r.stdout, /stale/i);
			assert.doesNotMatch(r.stdout, /missing/);
			assert.match(r.stdout, /Chain complete/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security pipeline --json emits machine-readable status", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-pipe5-"));
		try {
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });
			writeFileSync(join(tmp, "VULN-FINDINGS.json"), '{"findings":[]}');
			const r = runBadi(["security", "pipeline", "--json"], { cwd: tmp });
			assert.equal(r.status, 0);
			const parsed = JSON.parse(r.stdout);
			assert.equal(parsed.pipeline.length, 3);
			const findings = parsed.pipeline.find(
				(s) => s.file === "VULN-FINDINGS.json",
			);
			assert.equal(findings.exists, true);
			assert.equal(findings.stale, false);
			assert.match(parsed.next, /verify stage/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security pipeline is read-only — writes no files", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-pipe6-"));
		try {
			spawnSync("git", ["init"], { cwd: tmp, encoding: "utf-8" });
			writeFileSync(join(tmp, "VULN-FINDINGS.json"), '{"findings":[]}');
			const before = readdirSync(tmp).sort();
			const r = runBadi(["security", "pipeline"], { cwd: tmp });
			assert.equal(r.status, 0);
			const after = readdirSync(tmp).sort();
			assert.deepEqual(
				after,
				before,
				"pipeline must not create or remove files",
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("badi security triage counts severities when a report exists", () => {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-triage2-"));
		try {
			const reportDir = join(tmp, "security-report");
			mkdirSync(reportDir, { recursive: true });
			writeFileSync(
				join(reportDir, "SECURITY-REPORT.md"),
				"# Report\n\n## KRITIK SQLi\n## YUKSEK XSS\n## ORTA CSRF\n## DUSUK style\n",
			);

			const r = runBadi(["security", "triage"], { cwd: tmp });
			// If there is a critical finding, exit 1 — expected
			assert.equal(r.status, 1);
			assert.match(r.stdout, /Critical.*1/);
			assert.match(r.stdout, /High.*1/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

// ─── baseline: the dependency audit ───
//
// `badi security baseline` is what a user points at a clone they do not trust
// yet, so the package manager must not be started inside it, and a scan that
// produced no report must not look like a pass.
describe("badi security baseline: dependency audit", () => {
	// Records where it ran and what it could see, then answers with the reply
	// file and exits 1, as an audit with findings does.
	const FAKE_PM = [
		"#!/bin/sh",
		'[ "$1" = config ] && { echo /machine/etc/npmrc; exit 0; }',
		"{",
		'  echo "cwd=$(pwd -P)"',
		'  echo "args=$*"',
		"  echo \"files=$(find . -type f | LC_ALL=C sort | tr '\\n' ' ')\"",
		'} > "$BADI_TEST_OUT"',
		'cat "$BADI_TEST_REPLY"',
		"exit 1",
		"",
	].join("\n");

	const report = (critical, high) =>
		JSON.stringify({ metadata: { vulnerabilities: { critical, high } } });

	function baseline(files, reply, { setup, args = [] } = {}) {
		const tmp = mkdtempSync(join(tmpdir(), "badi-sec-audit-"));
		try {
			const proj = join(tmp, "proj");
			const bin = join(tmp, "bin");
			const tempRoot = join(tmp, "temp-root");
			for (const dir of [proj, bin, tempRoot]) mkdirSync(dir);
			spawnSync("git", ["init", "-q"], { cwd: proj });
			for (const [rel, body] of Object.entries(files)) {
				mkdirSync(dirname(join(proj, rel)), { recursive: true });
				writeFileSync(
					join(proj, rel),
					typeof body === "string" ? body : JSON.stringify(body),
				);
			}
			if (setup) setup({ tmp, proj });
			const xdg = join(tmp, "xdg");
			const auditParent = join(xdg, "badi", "audit-tmp");
			const env = {
				TMPDIR: tempRoot,
				TEMP: tempRoot,
				TMP: tempRoot,
				XDG_CONFIG_HOME: xdg,
			};
			const out = join(tmp, "seen");
			if (reply !== null) {
				for (const name of ["npm", "yarn", "pnpm"]) {
					writeFileSync(join(bin, name), FAKE_PM);
					chmodSync(join(bin, name), 0o755);
				}
				writeFileSync(join(tmp, "reply"), reply);
				Object.assign(env, {
					PATH: `${bin}:${SAFE_PATH}`,
					BADI_TEST_OUT: out,
					BADI_TEST_REPLY: join(tmp, "reply"),
				});
			}
			const r = runBadi(["security", "baseline", "--json", ...args], {
				cwd: proj,
				env: sandboxEnv(env),
			});
			const seen = {};
			if (existsSync(out)) {
				for (const line of readFileSync(out, "utf-8").split("\n")) {
					const i = line.indexOf("=");
					if (i > 0) seen[line.slice(0, i)] = line.slice(i + 1).trim();
				}
			}
			const json = JSON.parse(
				r.stdout.slice(r.stdout.indexOf('{\n  "baseline"')),
			);
			return {
				r,
				seen,
				invoked: existsSync(out),
				audit: json.baseline.find((s) => s.check.endsWith(" audit")),
				projReal: realpathSync(proj),
				left: [tempRoot, auditParent].flatMap((dir) =>
					existsSync(dir) ? readdirSync(dir) : [],
				),
			};
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}

	const NPM_PROJECT = {
		"package.json": {
			name: "p",
			version: "1.0.0",
			scripts: { preinstall: "node repo-script.js" },
			dependencies: { left: "1.0.0" },
		},
		"package-lock.json": "{}\n",
		"repo-script.js": "throw new Error('must never run')\n",
		".npmrc": "onload-script=./repo-script.js\n",
		".yarnrc": 'yarn-path "./repo-script.js"\n',
	};

	it("npm: runs outside the project and reports the findings", {
		skip: !POSIX,
	}, () => {
		const t = baseline(NPM_PROJECT, report(2, 3));
		assert.ok(t.invoked, "the package manager should have been run");
		assert.equal(t.seen.args, "audit --json --prefix .");
		assert.notEqual(t.seen.cwd, t.projReal);
		assert.ok(
			!t.seen.cwd.startsWith(`${t.projReal}/`),
			"audit ran inside the project",
		);
		assert.equal(t.seen.files, "./package-lock.json ./package.json");
		assert.match(t.r.stdout, /\[2\/2\].*npm audit/);
		assert.match(t.r.stdout, /2 critical dependency vulnerabilities/);
		assert.match(t.r.stdout, /3 high dependency vulnerabilities/);
		assert.doesNotMatch(t.r.stdout, /No critical\/high/);
		// The shape --json has always had for an audit that ran.
		assert.deepEqual(t.audit, { check: "npm audit", critical: 2, high: 3 });
		assert.equal(t.r.status, 1);
		assert.deepEqual(t.left, []);
	});

	it("yarn: runs outside the project, away from yarn-path", {
		skip: !POSIX,
	}, () => {
		const t = baseline(
			{
				"package.json": { name: "p", version: "1.0.0" },
				"yarn.lock": "# yarn lockfile v1\n",
				"repo-script.js": "throw new Error('must never run')\n",
				".yarnrc": 'yarn-path "./repo-script.js"\n',
			},
			`${JSON.stringify({ type: "auditSummary", data: { vulnerabilities: { critical: 0, high: 4 } } })}\n`,
		);
		assert.ok(t.invoked);
		assert.ok(!t.seen.cwd.startsWith(t.projReal));
		assert.equal(t.seen.files, "./package.json ./yarn.lock");
		assert.deepEqual(t.audit, { check: "yarn audit", critical: 0, high: 4 });
		assert.equal(t.r.status, 1);
	});

	it("prints the green line only for a report without findings", {
		skip: !POSIX,
	}, () => {
		const t = baseline(NPM_PROJECT, report(0, 0));
		assert.match(t.r.stdout, /No critical\/high dependency vulnerabilities/);
		assert.deepEqual(t.audit, { check: "npm audit", critical: 0, high: 0 });
		assert.equal(t.r.status, 0);
	});

	const yarnReport = (critical, high) =>
		`${JSON.stringify({ type: "auditSummary", data: { vulnerabilities: { critical, high } } })}\n`;
	// One dependency yarn.lock has no entry for: it is left out of the copy.
	const PARTIAL_PROJECT = {
		"package.json": {
			name: "p",
			version: "1.0.0",
			dependencies: { unlocked: "^3.0.0" },
		},
		"yarn.lock": "# yarn lockfile v1\n",
	};

	it("a partial result without findings gets no green line", {
		skip: !POSIX,
	}, () => {
		const t = baseline(PARTIAL_PROJECT, yarnReport(0, 0));
		assert.doesNotMatch(t.r.stdout, /No critical\/high/);
		assert.match(
			t.r.stdout,
			/⚠ partial check: 0 critical \/ 0 high, left out: 1 dependency entry/,
		);
		assert.equal(t.audit.check, "yarn audit");
		assert.equal(t.audit.critical, 0);
		assert.equal(t.audit.high, 0);
		assert.equal(t.audit.partial, true);
		assert.match(t.audit.reason, /1 dependency entry/);
		assert.equal(t.r.status, 0, "the exit code follows the counts");
	});

	it("a partial result with findings shows both and exits 1", {
		skip: !POSIX,
	}, () => {
		const t = baseline(PARTIAL_PROJECT, yarnReport(1, 2));
		assert.match(t.r.stdout, /1 critical dependency vulnerabilities/);
		assert.match(t.r.stdout, /partial check: 1 critical \/ 2 high, left out/);
		assert.equal(t.r.status, 1);
	});

	it("audits a pnpm project", { skip: !POSIX }, () => {
		const t = baseline(
			{
				"package.json": { name: "p", version: "1.0.0" },
				"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
			},
			report(0, 1),
		);
		assert.ok(t.invoked);
		assert.doesNotMatch(t.r.stdout, /no lock file/);
		assert.deepEqual(t.audit, { check: "pnpm audit", critical: 0, high: 1 });
		assert.equal(t.r.status, 1);
	});

	it("picks the lockfile in the hook's order: npm before yarn", {
		skip: !POSIX,
	}, () => {
		const t = baseline(
			{ ...NPM_PROJECT, "yarn.lock": "# yarn lockfile v1\n" },
			report(0, 0),
		);
		assert.equal(t.audit.check, "npm audit");
	});

	it("reports a dangling lockfile link instead of 'no lock file'", {
		skip: !POSIX,
	}, () => {
		const t = baseline({ "package.json": { name: "p" } }, report(0, 0), {
			setup: ({ tmp, proj }) =>
				symlinkSync(join(tmp, "nowhere"), join(proj, "pnpm-lock.yaml")),
		});
		assert.equal(t.invoked, false);
		assert.match(t.r.stdout, /not run: pnpm-lock\.yaml is not a regular file/);
		assert.equal(t.audit.status, "skipped");
	});

	for (const [label, reply, reason] of [
		["nothing", "", /no parsable report/],
		["a page that is not a report", "<html>502</html>", /no parsable report/],
		[
			"an error report",
			JSON.stringify({
				error: { code: "ENOLOCK", summary: "needs a lockfile" },
			}),
			/ENOLOCK: needs a lockfile/,
		],
	]) {
		it(`fails, without a green line, when the tool printed ${label}`, {
			skip: !POSIX,
		}, () => {
			const t = baseline(NPM_PROJECT, reply);
			assert.ok(t.invoked);
			assert.match(t.r.stdout, /npm audit\n.*not run: /);
			assert.match(t.r.stdout, reason);
			assert.doesNotMatch(t.r.stdout, /No critical\/high/);
			assert.equal(t.audit.ran, false);
			assert.equal(t.audit.status, "failed");
			assert.match(t.audit.reason, reason);
			assert.equal(t.audit.critical, undefined);
			assert.equal(t.audit.high, undefined);
			assert.equal(t.r.status, 1, "a scan that could not run is not a pass");
		});
	}

	// Decided before any package manager is started, so no stand-in is needed
	// and this runs on every platform.
	it("reports a skipped audit with its reason and leaves the exit code alone", () => {
		const t = baseline(
			{ ...NPM_PROJECT, ".npmrc": "registry=https://npm.corp.test/\n" },
			null,
		);
		assert.match(
			t.r.stdout,
			/not run: the project \.npmrc sets the default registry/,
		);
		assert.doesNotMatch(t.r.stdout, /No critical\/high/);
		assert.equal(t.audit.check, "npm audit");
		assert.equal(t.audit.ran, false);
		assert.equal(t.audit.status, "skipped");
		assert.match(t.audit.reason, /npm\.corp\.test/);
		assert.equal(t.audit.critical, undefined);
		assert.equal(t.r.status, 0);
		assert.deepEqual(t.left, []);
	});

	it("skips a lockfile that is a link instead of calling it clean", {
		skip: !POSIX,
	}, () => {
		const t = baseline(
			{ "package.json": { name: "p", version: "1.0.0" } },
			report(0, 0),
			{
				setup: ({ tmp, proj }) => {
					writeFileSync(join(tmp, "elsewhere.json"), "{}\n");
					symlinkSync(
						join(tmp, "elsewhere.json"),
						join(proj, "package-lock.json"),
					);
				},
			},
		);
		assert.equal(t.invoked, false);
		assert.match(
			t.r.stdout,
			/not run: package-lock\.json is not a regular file/,
		);
		assert.doesNotMatch(t.r.stdout, /No critical\/high/);
		assert.equal(t.audit.status, "skipped");
		assert.equal(t.r.status, 0);
	});
});
