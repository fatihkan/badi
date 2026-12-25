import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { join, relative, resolve } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import cron from "../lib/schedulers/cron.js";
import { pickScheduler, SCHEDULERS } from "../lib/schedulers/index.js";
import launchd from "../lib/schedulers/launchd.js";
import systemd from "../lib/schedulers/systemd.js";
import {
	listWatcherFiles,
	loadState,
	loadWatcher,
	parseEvery,
	runWatcher,
	saveState,
	statePath,
	writeReport,
} from "../lib/watchers/index.js";
import {
	parseFrontmatter,
	REPORT_DIR,
	resolveReportPath,
	validateWatcher,
	WatcherError,
} from "../lib/watchers/parse.js";
import { osRealpath } from "../lib/watchers/safe-fs.js";
import runFileCheck from "../lib/watchers/types/file.js";
import runGitCheck from "../lib/watchers/types/git.js";
import runLogCheck from "../lib/watchers/types/log.js";
import runShellCheck from "../lib/watchers/types/shell.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
const POSIX = process.platform !== "win32";

function mkTmp() {
	return mkdtempSync(join(tmpdir(), "badi-watcher-test-"));
}

// Nothing in this file may reach the developer's own config or scheduler.
//
// runWatcher keeps its run state under BADI_STATE_HOME, so the whole file
// runs with that pointed at a temporary directory. The CLI runs further down
// get their own home, state and config directories and a PATH without any
// scheduler binary (see the "badi agent CLI" block).
const STATE_DIR = mkTmp();
const ORIGINAL_STATE_HOME = process.env.BADI_STATE_HOME;
process.env.BADI_STATE_HOME = STATE_DIR;
after(() => {
	if (ORIGINAL_STATE_HOME === undefined) delete process.env.BADI_STATE_HOME;
	else process.env.BADI_STATE_HOME = ORIGINAL_STATE_HOME;
	rmSync(STATE_DIR, { recursive: true, force: true });
});

// Run fn with a PATH that holds no program at all: the availability probes of
// the scheduler adapters then find nothing, instead of asking the real
// crontab or systemctl.
function withEmptyPath(fn) {
	const empty = mkTmp();
	const prev = process.env.PATH;
	process.env.PATH = empty;
	try {
		return fn();
	} finally {
		process.env.PATH = prev;
		rmSync(empty, { recursive: true, force: true });
	}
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

	// The path of a file or log check comes with the watcher file. A relative
	// one has to stay inside the project: lines of a log end up in the report.
	it("log: a relative path that leaves the project is refused", () => {
		const sibling = mkTmp();
		try {
			writeFileSync(join(sibling, "secret.log"), "line one\nline two\n");
			const path = relative(dir, join(sibling, "secret.log"));
			assert.match(path, /^\.\./);
			const state = {};
			const r = runLogCheck({ type: "log", path }, { cwd: dir, state });
			assert.equal(r.pass, false);
			assert.match(r.message, /leaves the project/);
			assert.equal(r.details, undefined);
			assert.deepEqual(state, {});

			// refused for where it points, whether or not something is there yet
			for (const run of [runLogCheck, runFileCheck]) {
				const missing = run(
					{ type: "log", path: relative(dir, join(sibling, "later.log")) },
					{ cwd: dir, state },
				);
				assert.equal(missing.pass, false);
				assert.match(missing.message, /leaves the project/);
			}
			assert.deepEqual(state, {});
		} finally {
			rmSync(sibling, { recursive: true, force: true });
		}
	});

	it("file: a relative path that leaves the project is refused", () => {
		const sibling = mkTmp();
		try {
			writeFileSync(
				join(sibling, "package.json"),
				JSON.stringify({ dependencies: { a: "1" } }),
			);
			const path = relative(dir, join(sibling, "package.json"));
			for (const alert_on of ["changed", "dependency-added"]) {
				const state = {};
				const r = runFileCheck(
					{ type: "file", path, alert_on },
					{ cwd: dir, state },
				);
				assert.equal(r.pass, false);
				assert.match(r.message, /leaves the project/);
				assert.deepEqual(state, {});
			}
		} finally {
			rmSync(sibling, { recursive: true, force: true });
		}
	});

	it("log / file: a link out of the project is not followed for a relative path", {
		skip: !POSIX,
	}, () => {
		const outside = mkTmp();
		try {
			writeFileSync(join(outside, "secret.log"), "line one\nline two\n");
			mkdirSync(join(dir, "logs"), { recursive: true });
			// the file itself is a link, or a directory on the way is one
			symlinkSync(join(outside, "secret.log"), join(dir, "logs", "app.log"));
			symlinkSync(outside, join(dir, "ext"));
			for (const path of ["logs/app.log", "ext/secret.log"]) {
				const state = {};
				const log = runLogCheck({ type: "log", path }, { cwd: dir, state });
				assert.equal(log.pass, false, path);
				assert.match(log.message, /leaves the project/);
				assert.equal(log.details, undefined);
				const file = runFileCheck({ type: "file", path }, { cwd: dir, state });
				assert.equal(file.pass, false, path);
				assert.match(file.message, /leaves the project/);
				assert.deepEqual(state, {});
			}
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("log / file: a link that stays inside the project is followed", {
		skip: !POSIX,
	}, () => {
		writeFileSync(join(dir, "real.log"), "a\nb\n");
		symlinkSync(join(dir, "real.log"), join(dir, "current.log"));
		const log = runLogCheck(
			{ type: "log", path: "current.log" },
			{ cwd: dir, state: {} },
		);
		assert.match(log.message, /2 new lines/);
		const file = runFileCheck(
			{ type: "file", path: "current.log" },
			{ cwd: dir, state: {} },
		);
		assert.equal(file.pass, true);
	});

	it("log / file: an absolute path elsewhere is an explicit choice and still works", () => {
		const outside = mkTmp();
		try {
			const path = join(outside, "app.log");
			writeFileSync(path, "line one\nline two\n");
			const log = runLogCheck({ type: "log", path }, { cwd: dir, state: {} });
			assert.match(log.message, /2 new lines/);
			assert.deepEqual(log.details, ["line one", "line two"]);
			const file = runFileCheck(
				{ type: "file", path },
				{ cwd: dir, state: {} },
			);
			assert.equal(file.pass, true);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("log / file: a relative path with nothing there is reported as before", () => {
		const log = runLogCheck(
			{ type: "log", path: "not-there.log" },
			{ cwd: dir, state: {} },
		);
		assert.equal(log.pass, true);
		assert.match(log.message, /No log/);
		const file = runFileCheck(
			{ type: "file", path: "not-there.txt" },
			{ cwd: dir, state: {} },
		);
		assert.equal(file.pass, false);
		assert.match(file.message, /File not found/);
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
		withEmptyPath(() => {
			// launchd is there on every Mac; the others are found by running
			// their binary, and none is on this PATH
			if (process.platform === "darwin") {
				assert.equal(pickScheduler().id, "launchd");
			} else {
				assert.throws(() => pickScheduler(), /No scheduler available/);
			}
			assert.throws(() => pickScheduler("no-such"), /Unknown scheduler/);
		});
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

describe("watcher run state", () => {
	it("is kept where BADI_STATE_HOME points when it is used, not when the module was loaded", () => {
		const first = mkTmp();
		const second = mkTmp();
		const prev = process.env.BADI_STATE_HOME;
		try {
			process.env.BADI_STATE_HOME = first;
			saveState({ one: { size: 1 } });
			assert.equal(statePath(), join(first, "watcher-state.json"));
			assert.ok(existsSync(join(first, "watcher-state.json")));
			assert.deepEqual(loadState(), { one: { size: 1 } });

			// a directory that does not exist yet
			process.env.BADI_STATE_HOME = join(second, "nested", "state");
			assert.deepEqual(loadState(), {});
			saveState({ two: {} });
			assert.deepEqual(
				JSON.parse(
					readFileSync(
						join(second, "nested", "state", "watcher-state.json"),
						"utf-8",
					),
				),
				{ two: {} },
			);
			assert.deepEqual(readdirSync(first), ["watcher-state.json"]);
		} finally {
			process.env.BADI_STATE_HOME = prev;
			rmSync(first, { recursive: true, force: true });
			rmSync(second, { recursive: true, force: true });
		}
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

	// A link target is resolved by the OS component by component: in
	// "L/../landed.md" the ".." is taken from where L leads. A resolver that
	// works on the text of the target drops "L/.." and sees a file inside the
	// reports directory, while the write goes somewhere else.
	it("refuses a report link whose target goes out through '<link>/..'", {
		skip: noSymlinks,
	}, () => {
		const dir = mkTmp();
		const outside = mkTmp();
		try {
			const reports = join(dir, ...REPORT_DIR.split("/"));
			mkdirSync(reports, { recursive: true });
			mkdirSync(join(outside, "deep"));
			symlinkSync(join(outside, "deep"), join(reports, "L"));
			// what the text of the target seems to name: a file in the reports directory
			writeFileSync(join(reports, "landed.md"), "decoy\n");
			symlinkSync("L/../landed.md", join(reports, "r.md"));
			const watcher = {
				name: "esc",
				description: "",
				reportTo: `${REPORT_DIR}/r.md`,
			};
			const refused = (e) =>
				e instanceof WatcherError && /symlink/.test(e.message);

			// the place the OS reaches does not exist yet: writing would create it
			assert.throws(() => writeReport(watcher, [], "alert", dir), refused);
			assert.equal(existsSync(join(outside, "landed.md")), false);

			// ... or it exists, and would be appended to
			writeFileSync(join(outside, "landed.md"), "keep\n");
			assert.throws(() => writeReport(watcher, [], "alert", dir), refused);
			assert.throws(() => resolveReportPath(dir, watcher.reportTo), refused);
			assert.equal(readFileSync(join(outside, "landed.md"), "utf-8"), "keep\n");
			assert.equal(
				readFileSync(join(reports, "landed.md"), "utf-8"),
				"decoy\n",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});

	// Where the OS call for resolving a path does not work (it needs /proc
	// with some C libraries, and fails on some Windows drive types), the
	// resolver falls back to the JS one, which is the one that reads link
	// targets as text. Its answer may only be used when it is the same file.
	describe("when the native realpath is not available", () => {
		function withoutNative(fn) {
			const native = realpathSync.native;
			realpathSync.native = () => {
				throw Object.assign(new Error("not available"), { code: "ENOSYS" });
			};
			try {
				return fn(native);
			} finally {
				realpathSync.native = native;
			}
		}

		it("an ordinary path still resolves, and reports still get written", () => {
			const dir = mkTmp();
			try {
				withoutNative(() => {
					// the JS resolver's answer, which here is the same directory
					assert.equal(osRealpath(dir), realpathSync(dir));
					writeReport(
						{ name: "plain", description: "", reportTo: `${REPORT_DIR}/p.md` },
						[],
						"ok",
						dir,
					);
				});
				assert.match(
					readFileSync(join(dir, ...REPORT_DIR.split("/"), "p.md"), "utf-8"),
					/— OK/,
				);
				// a path that does not exist fails either way
				withoutNative(() => {
					assert.throws(() => osRealpath(join(dir, "missing")));
				});
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});

		it("an answer that is not the file the OS reaches is not used", {
			skip: noSymlinks,
		}, () => {
			const dir = mkTmp();
			const outside = mkTmp();
			try {
				const reports = join(dir, ...REPORT_DIR.split("/"));
				mkdirSync(reports, { recursive: true });
				mkdirSync(join(outside, "deep"));
				symlinkSync(join(outside, "deep"), join(reports, "L"));
				writeFileSync(join(reports, "landed.md"), "decoy\n");
				writeFileSync(join(outside, "landed.md"), "keep\n");
				symlinkSync("L/../landed.md", join(reports, "r.md"));
				withoutNative((native) => {
					// whatever comes back, it is never the file the link does not lead to
					let answer = null;
					try {
						answer = osRealpath(join(reports, "r.md"));
					} catch {
						// refused: fine
					}
					assert.notEqual(answer, native(join(reports, "landed.md")));
					assert.throws(
						() => resolveReportPath(dir, `${REPORT_DIR}/r.md`),
						(e) => e instanceof WatcherError && /symlink/.test(e.message),
					);
				});
				assert.equal(
					readFileSync(join(outside, "landed.md"), "utf-8"),
					"keep\n",
				);
			} finally {
				rmSync(dir, { recursive: true, force: true });
				rmSync(outside, { recursive: true, force: true });
			}
		});
	});
});

// Stand-in for crontab(1): reads and writes the one file named by
// BADI_TEST_CRONTAB, with shell builtins only, so it works on a PATH that
// holds nothing else. With it, `--scheduler cron` has a scheduler to plan
// for without any real one being within reach.
const CRONTAB_STAND_IN = `#!/bin/sh
case "$1" in
-l)
	[ -f "$BADI_TEST_CRONTAB" ] || exit 1
	while IFS= read -r line || [ -n "$line" ]; do
		printf '%s\\n' "$line"
	done <"$BADI_TEST_CRONTAB"
	;;
-)
	while IFS= read -r line || [ -n "$line" ]; do
		printf '%s\\n' "$line"
	done >"$BADI_TEST_CRONTAB"
	;;
*)
	exit 2
	;;
esac
`;

describe("badi agent CLI", () => {
	// Every run below gets a home, a state and a config directory of its own,
	// and a PATH that is an empty directory: `agent list`, `install` and
	// `remove` ask the scheduler adapters, and those must find neither the
	// developer's LaunchAgents and units nor a crontab or systemctl binary.
	let base;
	let dir;
	let env;

	function badi(args, opts = {}) {
		return execFileSync(process.execPath, [CLI, ...args], {
			cwd: dir,
			stdio: "pipe",
			encoding: "utf-8",
			env,
			...opts,
		});
	}

	beforeEach(() => {
		base = mkTmp();
		dir = join(base, "project");
		for (const d of ["project", "home", "state", "xdg", "bin"]) {
			mkdirSync(join(base, d));
		}
		env = { ...process.env };
		// Windows keeps its own spelling of the name; leave one PATH only.
		for (const key of Object.keys(env)) {
			if (key.toLowerCase() === "path") delete env[key];
		}
		Object.assign(env, {
			HOME: join(base, "home"),
			USERPROFILE: join(base, "home"),
			BADI_STATE_HOME: join(base, "state"),
			XDG_CONFIG_HOME: join(base, "xdg"),
			PATH: join(base, "bin"),
			BADI_TEST_CRONTAB: join(base, "crontab.txt"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			CI: "1",
		});
		badi(["init", "--harness", "claude", "--no-save"]);
	});

	afterEach(() => {
		rmSync(base, { recursive: true, force: true });
	});

	it("agent list shows the installed templates", () => {
		const out = badi(["agent", "list"]);
		assert.match(out, /project-health/);
		assert.match(out, /deploy-watchdog/);
	});

	it("agent create creates a new watcher", () => {
		badi(["agent", "create", "yeni-watcher", "--template", "project-health"]);
		const p = join(dir, ".claude", "watchers", "yeni-watcher.md");
		assert.ok(existsSync(p));
		const body = readFileSync(p, "utf-8");
		assert.match(body, /name: yeni-watcher/);
	});

	it("agent create rejects an invalid name", () => {
		assert.throws(() => badi(["agent", "create", "Has Space"]));
	});

	it("agent install --dry-run does not write", { skip: !POSIX }, () => {
		const standIn = join(base, "bin", "crontab");
		writeFileSync(standIn, CRONTAB_STAND_IN);
		chmodSync(standIn, 0o755);
		const out = badi([
			"agent",
			"install",
			"project-health",
			"--scheduler",
			"cron",
			"--dry-run",
		]);
		assert.match(out, /DRY-RUN/);
		assert.match(out, /agent run project-health --scheduled/);
		assert.equal(existsSync(join(base, "crontab.txt")), false);
		assert.deepEqual(readdirSync(join(base, "state")), []);
		assert.deepEqual(readdirSync(join(base, "home")), []);
	});

	it("agent install refuses a shell watcher without --yes when there is no TTY", () => {
		// project-health carries a shell check. stdio is piped, so stdin is not a
		// TTY and there is nobody to answer the prompt. If the refusal ever
		// regresses, the adapters still cannot reach a real scheduler from here.
		let err = null;
		try {
			badi(["agent", "install", "project-health"]);
		} catch (e) {
			err = e;
		}
		assert.ok(err, "install must not succeed");
		assert.equal(err.status, 1);
		assert.match(err.stderr, /--yes/);
		// what would be agreed to is shown first
		assert.match(err.stdout, /"npm test --silent"/);
		assert.deepEqual(readdirSync(join(base, "state")), []);
	});

	it("agent install gives a clean error for an unknown watcher", () => {
		assert.throws(() => {
			badi(["agent", "install", "yok-boyle", "--dry-run"]);
		}, /No watcher/);
	});

	it("agent tail gives a clean error for an unknown watcher", () => {
		assert.throws(() => {
			badi(["agent", "tail", "yok-boyle"]);
		}, /No watcher/);
	});

	it("agent --help shows the --yes flag on the install line", () => {
		const out = badi(["agent", "--help"]);
		assert.match(out, /install .*--yes/);
	});

	it("agent --help says what the pin covers and what it does not", () => {
		const out = badi(["agent", "--help"]);
		assert.match(out, /run <name> --scheduled/);
		assert.match(
			out,
			/The pin covers the watcher\nfile, not the scripts its commands call/,
		);
		assert.match(out, /must stay inside the project/);
	});

	it("agent status does not error in an empty project", () => {
		const empty = join(base, "empty");
		mkdirSync(empty);
		const r = badi(["agent", "status"], { cwd: empty });
		assert.match(r, /No registered watcher|In the last/);
	});

	it("agent remove deletes watcher.md", () => {
		badi(["agent", "remove", "project-health"]);
		const p = join(dir, ".claude", "watchers", "project-health.md");
		assert.equal(existsSync(p), false);
	});

	it("the shipped templates say what a scheduled run does not pin", () => {
		const health = readFileSync(
			join(dir, ".claude", "watchers", "project-health.md"),
			"utf-8",
		);
		assert.match(health, /not the scripts its commands call/);
		// the templates still load, and their frontmatter is what it was
		const w = loadWatcher(
			join(dir, ".claude", "watchers", "project-health.md"),
		);
		assert.deepEqual(
			w.watches.map((c) => c.type),
			["git", "shell", "file", "log"],
		);
		const dog = loadWatcher(
			join(dir, ".claude", "watchers", "deploy-watchdog.md"),
		);
		assert.equal(dog.active, false);
	});
});
