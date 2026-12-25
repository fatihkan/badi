import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import cron from "../lib/schedulers/cron.js";
import { pickScheduler, SCHEDULERS } from "../lib/schedulers/index.js";
import launchd from "../lib/schedulers/launchd.js";
import systemd from "../lib/schedulers/systemd.js";
import {
	listWatcherFiles,
	loadWatcher,
	parseEvery,
	runWatcher,
} from "../lib/watchers/index.js";
import {
	parseFrontmatter,
	REPORT_DIR,
	resolveReportPath,
	validateWatcher,
	WatcherError,
} from "../lib/watchers/parse.js";
import runFileCheck from "../lib/watchers/types/file.js";
import runGitCheck from "../lib/watchers/types/git.js";
import runLogCheck from "../lib/watchers/types/log.js";
import runShellCheck from "../lib/watchers/types/shell.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");

function mkTmp() {
	return mkdtempSync(join(tmpdir(), "badi-watcher-test-"));
}

function writeWatcher(dir, name, frontmatter, body = "") {
	const p = join(dir, ".claude", "watchers", `${name}.md`);
	mkdirSync(join(p, ".."), { recursive: true });
	writeFileSync(p, `---\n${frontmatter}\n---\n${body}`);
	return p;
}

describe("watcher parse", () => {
	it("frontmatter parser reads simple field + list", () => {
		const content = `---
name: x
active: true
every: 15m
watch:
  - type: git
    pattern: WIP
    scope: last-5-commits
  - type: shell
    command: echo ok
---
body`;
		const { meta, body } = parseFrontmatter(content);
		assert.equal(meta.name, "x");
		assert.equal(meta.active, true);
		assert.equal(meta.every, "15m");
		assert.equal(meta.watch.length, 2);
		assert.equal(meta.watch[0].type, "git");
		assert.equal(meta.watch[0].pattern, "WIP");
		assert.equal(meta.watch[1].type, "shell");
		assert.equal(body.trim(), "body");
	});

	it("errors when frontmatter has no closing", () => {
		assert.throws(() => parseFrontmatter("---\nfoo: bar\n"), WatcherError);
	});

	it("errors when frontmatter has no start", () => {
		assert.throws(() => parseFrontmatter("foo: bar\n"), WatcherError);
	});

	it("parseEvery: 15m = 900", () => assert.equal(parseEvery("15m"), 900));
	it("parseEvery: 1h = 3600", () => assert.equal(parseEvery("1h"), 3600));
	it("parseEvery: daily = 86400", () =>
		assert.equal(parseEvery("daily"), 86400));
	it("parseEvery: 30s is rejected (min 60s)", () =>
		assert.throws(() => parseEvery("30s"), WatcherError));
	it("parseEvery: invalid format is rejected", () =>
		assert.throws(() => parseEvery("abc"), WatcherError));

	it("validateWatcher: errors when name is missing", () => {
		assert.throws(
			() => validateWatcher({ watch: [{ type: "git" }] }),
			WatcherError,
		);
	});

	it("validateWatcher: errors when the watch list is empty", () => {
		assert.throws(
			() => validateWatcher({ name: "xy", watch: [] }),
			/watch list empty/,
		);
	});

	it("validateWatcher: invalid type is rejected", () => {
		assert.throws(
			() =>
				validateWatcher({
					name: "xy",
					watch: [{ type: "invalid" }],
				}),
			/invalid/i,
		);
	});

	it("validateWatcher: invalid name format is rejected", () => {
		assert.throws(
			() =>
				validateWatcher({
					name: "Has Space",
					watch: [{ type: "git" }],
				}),
			/Invalid name/,
		);
	});

	it("loadWatcher: parses + validates the .md file", () => {
		const dir = mkTmp();
		try {
			const p = writeWatcher(
				dir,
				"my",
				"name: my\nevery: 10m\nwatch:\n  - type: git\n    pattern: x",
				"notes",
			);
			const w = loadWatcher(p);
			assert.equal(w.name, "my");
			assert.equal(w.every, "10m");
			assert.equal(w.watches.length, 1);
			assert.equal(w.active, true);
			assert.ok(w.reportTo.includes("my"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("listWatcherFiles returns [] in an empty project", () => {
		const dir = mkTmp();
		try {
			assert.deepEqual(listWatcherFiles(dir), []);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// report_to arrives with the watcher file, which can come from a cloned
	// repository. It is written to and appended to, so it must not be able to
	// name anything but a report.
	const base = { name: "rt", watch: [{ type: "git", pattern: "x" }] };

	it("validateWatcher: report_to defaults into the reports directory", () => {
		assert.equal(validateWatcher(base).reportTo, `${REPORT_DIR}/rt.md`);
	});

	it("validateWatcher: report_to may use a subdirectory of the reports directory", () => {
		const w = validateWatcher({
			...base,
			report_to: `${REPORT_DIR}/team/rt.md`,
		});
		assert.equal(w.reportTo, `${REPORT_DIR}/team/rt.md`);
	});

	for (const bad of [
		"../../.profile",
		"/tmp/rt.md",
		"CLAUDE.md",
		".git/hooks/pre-commit",
		".claude/hooks/guard-bash.mjs",
		".claude/agents/auditor.md",
		`${REPORT_DIR}/../../../CLAUDE.md`,
		`${REPORT_DIR}/rt.sh`,
		`${REPORT_DIR}/rt`,
		REPORT_DIR,
	]) {
		it(`validateWatcher: report_to '${bad}' is rejected`, () => {
			assert.throws(
				() => validateWatcher({ ...base, report_to: bad }),
				(e) => e instanceof WatcherError && /report_to/.test(e.message),
			);
		});
	}
});

describe("watcher types", () => {
	let dir;
	before(() => {
		dir = mkTmp();
	});
	after(() => rmSync(dir, { recursive: true, force: true }));

	it("shell: detects fail on exit-nonzero", () => {
		const r = runShellCheck(
			{ type: "shell", command: "exit 3", alert_on: "exit-nonzero" },
			{ cwd: dir, state: {} },
		);
		assert.equal(r.pass, false);
		assert.match(r.message, /Exit 3/);
	});

	it("shell: exit 0 is valid", () => {
		const r = runShellCheck(
			{ type: "shell", command: "true", alert_on: "exit-nonzero" },
			{ cwd: dir, state: {} },
		);
		assert.equal(r.pass, true);
	});

	it("shell: stdout-match alert", () => {
		const r = runShellCheck(
			{
				type: "shell",
				command: "echo 'found ERROR line'",
				alert_on: "stdout-match:ERROR",
			},
			{ cwd: dir, state: {} },
		);
		assert.equal(r.pass, false);
		assert.match(r.message, /stdout match/);
	});

	it("shell: timeout", () => {
		const r = runShellCheck(
			{
				type: "shell",
				command: "sleep 5",
				alert_on: "exit-nonzero",
				timeout: "1s",
			},
			{ cwd: dir, state: {} },
		);
		assert.equal(r.pass, false);
	});

	it("file: OK when unchanged", () => {
		const p = join(dir, "tmp-file.txt");
		writeFileSync(p, "v1");
		const state = {};
		// ilk kosma state'i kaydeder
		runFileCheck({ type: "file", path: "tmp-file.txt" }, { cwd: dir, state });
		// ikinci kosma: ayni dosya
		const r2 = runFileCheck(
			{ type: "file", path: "tmp-file.txt" },
			{ cwd: dir, state },
		);
		assert.equal(r2.pass, true);
	});

	it("file: fails when changed", () => {
		const p = join(dir, "tmp-file2.txt");
		writeFileSync(p, "v1");
		const state = {};
		runFileCheck({ type: "file", path: "tmp-file2.txt" }, { cwd: dir, state });
		const future = new Date(Date.now() + 2000);
		utimesSync(p, future, future);
		writeFileSync(p, "v2-longer");
		const r = runFileCheck(
			{ type: "file", path: "tmp-file2.txt" },
			{ cwd: dir, state },
		);
		assert.equal(r.pass, false);
		assert.match(r.message, /changed/);
	});

	it("file: detects dependency-added", () => {
		const p = join(dir, "package.json");
		writeFileSync(p, JSON.stringify({ dependencies: { a: "1" } }));
		const state = {};
		runFileCheck(
			{ type: "file", path: "package.json", alert_on: "dependency-added" },
			{ cwd: dir, state },
		);
		writeFileSync(p, JSON.stringify({ dependencies: { a: "1", b: "2" } }));
		const r = runFileCheck(
			{ type: "file", path: "package.json", alert_on: "dependency-added" },
			{ cwd: dir, state },
		);
		assert.equal(r.pass, false);
		assert.match(r.message, /new dependencies/);
		assert.ok(r.details.some((d) => d.includes("b@")));
	});

	it("log: first run is OK", () => {
		const p = join(dir, "new.log");
		writeFileSync(p, "line1\nline2\n");
		const state = {};
		// state'i sifirlayan ilk cagri — ilk kosma "yeni giris yok" demek icin
		// mevcut size'i kaydediyor
		const _r1 = runLogCheck(
			{ type: "log", path: "new.log" },
			{ cwd: dir, state },
		);
		// sonrasinda ayni boyutta kaldigi icin pass
		const r2 = runLogCheck(
			{ type: "log", path: "new.log" },
			{ cwd: dir, state },
		);
		assert.equal(r2.pass, true);
	});

	it("log: alerts when a new line is added", () => {
		const p = join(dir, "new2.log");
		writeFileSync(p, "a\n");
		const state = {};
		runLogCheck({ type: "log", path: "new2.log" }, { cwd: dir, state });
		writeFileSync(p, "a\nb\nc\n");
		const r = runLogCheck(
			{ type: "log", path: "new2.log" },
			{ cwd: dir, state },
		);
		assert.equal(r.pass, false);
		assert.match(r.message, /new lines/);
	});

	it("log: filters with pattern-match", () => {
		const p = join(dir, "new3.log");
		writeFileSync(p, "info: ok\n");
		const state = {};
		runLogCheck({ type: "log", path: "new3.log" }, { cwd: dir, state });
		writeFileSync(p, "info: ok\nERROR: bozuldu\ninfo: tamam\n");
		const r = runLogCheck(
			{ type: "log", path: "new3.log", alert_on: "pattern-match:ERROR" },
			{ cwd: dir, state },
		);
		assert.equal(r.pass, false);
		assert.match(r.message, /ERROR/);
	});

	it("git: fails in a non-git directory", () => {
		const r = runGitCheck(
			{ type: "git", pattern: "WIP" },
			{ cwd: dir, state: {} },
		);
		assert.equal(r.pass, false);
	});
});

describe("schedulers", () => {
	it("pickScheduler chooses correctly per platform", () => {
		const s = pickScheduler();
		if (process.platform === "darwin") assert.equal(s.id, "launchd");
		// Linux/other: systemd veya cron
	});

	it("launchd dry-run generates plist content", () => {
		if (process.platform !== "darwin") return;
		const r = launchd.install(
			{
				name: "test-dry",
				cmd: "node",
				args: ["--version"],
				cwd: "/tmp",
				intervalSeconds: 900,
				logDir: "/tmp",
			},
			{ dryRun: true },
		);
		assert.ok(r.plan.endsWith(".plist"));
		assert.match(r.content, /<key>Label<\/key>/);
		assert.match(r.content, /com\.badi\.watcher\.test-dry/);
		assert.match(r.content, /<integer>900<\/integer>/);
	});

	it("systemd dry-run plans two files", () => {
		const r = systemd.install(
			{
				name: "test-dry",
				cmd: "node",
				args: ["--version"],
				cwd: "/tmp",
				intervalSeconds: 900,
			},
			{ dryRun: true },
		);
		assert.ok(r.plan.service.includes(".service"));
		assert.ok(r.plan.timer.includes(".timer"));
		assert.match(r.content.service, /ExecStart=node --version/);
		assert.match(r.content.timer, /OnUnitActiveSec=15min/);
	});

	it("cron dry-run generates cron expr + marker", () => {
		const r = cron.install(
			{
				name: "test-dry",
				cmd: "node",
				args: ["--version"],
				cwd: "/tmp",
				intervalSeconds: 900,
			},
			{ dryRun: true },
		);
		assert.match(r.plan.line, /\*\/15 \* \* \* \*/);
		assert.match(r.plan.marker, /badi-watcher:test-dry/);
	});

	it("4 schedulers registered in the registry", () => {
		const ids = SCHEDULERS.map((s) => s.id).sort();
		assert.deepEqual(ids, ["cron", "launchd", "systemd", "taskscheduler"]);
	});
});

describe("runWatcher end-to-end", () => {
	it("all checks + report writing", async () => {
		const dir = mkTmp();
		try {
			const p = writeWatcher(
				dir,
				"e2e",
				'name: e2e\nevery: 15m\nwatch:\n  - type: shell\n    command: "true"\n    alert_on: exit-nonzero',
				"",
			);
			const { watcher, results, overall } = await runWatcher(p, { cwd: dir });
			assert.equal(watcher.name, "e2e");
			assert.equal(results.length, 1);
			assert.equal(results[0].pass, true);
			assert.equal(overall, "ok");
			// report yazildi
			const reportPath = join(
				dir,
				".claude",
				"workspace",
				"watcher-reports",
				"e2e.md",
			);
			assert.ok(existsSync(reportPath));
			const content = readFileSync(reportPath, "utf-8");
			assert.match(content, /# Watcher Report: e2e/);
			assert.match(content, /— OK/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a watcher with active: false is skipped", async () => {
		const dir = mkTmp();
		try {
			const p = writeWatcher(
				dir,
				"off",
				"name: off\nactive: false\nevery: 15m\nwatch:\n  - type: shell\n    command: true",
				"",
			);
			const r = await runWatcher(p, { cwd: dir });
			assert.equal(r.overall, "skipped");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// A repository can commit a symlink, so the lexical check alone is not
	// enough: the reports directory (or the report itself) may point elsewhere.
	const noSymlinks = process.platform === "win32";

	it("refuses to write a report through a symlinked reports directory", {
		skip: noSymlinks,
	}, async () => {
		const dir = mkTmp();
		const outside = mkTmp();
		try {
			const p = writeWatcher(
				dir,
				"esc",
				'name: esc\nevery: 15m\nwatch:\n  - type: shell\n    command: "true"',
			);
			mkdirSync(join(dir, ".claude", "workspace"), { recursive: true });
			symlinkSync(outside, join(dir, ...REPORT_DIR.split("/")));
			await assert.rejects(
				() => runWatcher(p, { cwd: dir }),
				(e) => e instanceof WatcherError && /symlink/.test(e.message),
			);
			assert.deepEqual(readdirSync(outside), []);
		} finally {
			rmSync(dir, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("refuses a report path that is a symlink out of the reports directory", {
		skip: noSymlinks,
	}, () => {
		const dir = mkTmp();
		const outside = mkTmp();
		try {
			const reports = join(dir, ...REPORT_DIR.split("/"));
			mkdirSync(reports, { recursive: true });
			// existing target
			writeFileSync(join(outside, "target.md"), "keep\n");
			symlinkSync(join(outside, "target.md"), join(reports, "a.md"));
			// dangling target: writing through it would create the file
			symlinkSync(join(outside, "new.md"), join(reports, "b.md"));
			for (const name of ["a.md", "b.md"]) {
				assert.throws(
					() => resolveReportPath(dir, `${REPORT_DIR}/${name}`),
					(e) => e instanceof WatcherError && /symlink/.test(e.message),
				);
			}
			assert.equal(readFileSync(join(outside, "target.md"), "utf-8"), "keep\n");
			assert.equal(existsSync(join(outside, "new.md")), false);
			// a plain path in the same directory still resolves
			assert.equal(
				resolveReportPath(dir, `${REPORT_DIR}/ok.md`),
				join(reports, "ok.md"),
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});
});

describe("badi agent CLI", () => {
	let dir;
	beforeEach(() => {
		dir = mkTmp();
		execFileSync("node", [CLI, "init", "--harness", "claude", "--no-save"], {
			cwd: dir,
			stdio: "pipe",
		});
	});

	it("agent list shows the installed templates", () => {
		const out = execFileSync("node", [CLI, "agent", "list"], {
			cwd: dir,
			encoding: "utf-8",
		});
		assert.match(out, /project-health/);
		assert.match(out, /deploy-watchdog/);
	});

	it("agent create creates a new watcher", () => {
		execFileSync(
			"node",
			[CLI, "agent", "create", "yeni-watcher", "--template", "project-health"],
			{ cwd: dir, stdio: "pipe", env: { ...process.env, CI: "1" } },
		);
		const p = join(dir, ".claude", "watchers", "yeni-watcher.md");
		assert.ok(existsSync(p));
		const body = readFileSync(p, "utf-8");
		assert.match(body, /name: yeni-watcher/);
	});

	it("agent create rejects an invalid name", () => {
		assert.throws(() =>
			execFileSync("node", [CLI, "agent", "create", "Has Space"], {
				cwd: dir,
				stdio: "pipe",
				env: { ...process.env, CI: "1" },
			}),
		);
	});

	it("agent install --dry-run does not write", () => {
		const out = execFileSync(
			"node",
			[CLI, "agent", "install", "project-health", "--dry-run"],
			{ cwd: dir, encoding: "utf-8" },
		);
		assert.match(out, /DRY-RUN/);
	});

	it("agent install refuses a shell watcher without --yes when there is no TTY", () => {
		// project-health carries a shell check. stdio is piped, so stdin is not a
		// TTY and there is nobody to answer the prompt.
		const fakeHome = mkTmp();
		// If the refusal ever regresses, the scheduler adapters must not reach
		// the real launchd/cron/systemd from a test run: no scheduler binary is
		// on this PATH and HOME points at a throwaway directory.
		const env = {
			...process.env,
			HOME: fakeHome,
			USERPROFILE: fakeHome,
			PATH: fakeHome,
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
		};
		let err = null;
		try {
			execFileSync(
				process.execPath,
				[CLI, "agent", "install", "project-health"],
				{ cwd: dir, stdio: "pipe", encoding: "utf-8", env },
			);
		} catch (e) {
			err = e;
		} finally {
			rmSync(fakeHome, { recursive: true, force: true });
		}
		assert.ok(err, "install must not succeed");
		assert.equal(err.status, 1);
		assert.match(err.stderr, /--yes/);
	});

	it("agent install gives a clean error for an unknown watcher", () => {
		assert.throws(() => {
			execFileSync(
				"node",
				[CLI, "agent", "install", "yok-boyle", "--dry-run"],
				{ cwd: dir, stdio: "pipe", encoding: "utf-8" },
			);
		}, /No watcher/);
	});

	it("agent tail gives a clean error for an unknown watcher", () => {
		assert.throws(() => {
			execFileSync("node", [CLI, "agent", "tail", "yok-boyle"], {
				cwd: dir,
				stdio: "pipe",
				encoding: "utf-8",
			});
		}, /No watcher/);
	});

	it("agent --help shows the --yes flag on the install line", () => {
		const out = execFileSync("node", [CLI, "agent", "--help"], {
			cwd: dir,
			encoding: "utf-8",
		});
		assert.match(out, /install .*--yes/);
	});

	it("agent status does not error in an empty project", () => {
		const r = execFileSync("node", [CLI, "agent", "status"], {
			cwd: mkTmp(),
			encoding: "utf-8",
		});
		assert.match(r, /No registered watcher|In the last/);
	});

	it("agent remove deletes watcher.md", () => {
		execFileSync("node", [CLI, "agent", "remove", "project-health"], {
			cwd: dir,
			stdio: "pipe",
		});
		const p = join(dir, ".claude", "watchers", "project-health.md");
		assert.equal(existsSync(p), false);
	});
});
