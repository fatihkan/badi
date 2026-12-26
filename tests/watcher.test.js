import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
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
	readRecentEntries,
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
import { printable, printableMessage } from "../lib/watchers/printable.js";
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

	it("parseEvery: a cron expression is accepted", () => {
		for (const spec of [
			"cron:*/5 * * * *",
			"cron:0 9 * * MON-FRI",
			"cron:0,30 8-18 * * 1-5",
			"cron:15 14 1 * *",
		]) {
			assert.equal(parseEvery(spec), null, spec);
		}
	});

	// The value is shown on the terminal by `agent install` and `agent list`.
	it("parseEvery: after 'cron:' only the characters of a cron expression are accepted", () => {
		for (const spec of [
			"cron:",
			'cron:"*/5 * * * *"',
			"cron:*/5 * * * *\n",
			"cron:*/5 * * * *\t",
			"cron:0 0 * * * ; id",
			"cron:$(id)",
			"cron:\u001b[2K*/5 * * * *",
			"cron:* * * * *\u009b2K",
			"cron:* * * * *\u202e",
			"cron:* * * * *\u061c",
			"cron:@daily",
		]) {
			assert.throws(
				() => parseEvery(spec),
				(e) =>
					e instanceof WatcherError && /Invalid every format/.test(e.message),
				JSON.stringify(spec),
			);
		}
	});

	it("parseEvery: the error quotes the value escaped, never as it is", () => {
		for (const spec of ["cron:\u001b[2K", "\u001b[2Kabc", "5m\u202e"]) {
			let message = "";
			try {
				parseEvery(spec);
			} catch (e) {
				message = e.message;
			}
			assert.match(message, /Invalid every format: "/);
			assert.equal(message.includes("\u001b"), false, JSON.stringify(message));
			assert.equal(message.includes("\u202e"), false, JSON.stringify(message));
		}
	});

	// These messages are printed by `agent list`, and by a failed install,
	// run or tail.
	it("loadWatcher: an error never carries text of the file as it is", () => {
		const dir = mkTmp();
		const raw = ["\u001b[2K", "\u009b", "\u202e", "\u061c"];
		try {
			for (const [label, frontmatter] of [
				[
					"every",
					'name: bad\nevery: "\u001b[2K\u009b\u202e\u061c"\nwatch:\n  - type: git',
				],
				["type", 'name: bad\nwatch:\n  - type: "\u001b[2K\u009b\u202e\u061c"'],
				[
					"report_to",
					'name: bad\nreport_to: "\u001b[2K\u009b\u202e\u061c.md"\nwatch:\n  - type: git',
				],
				["name", 'name: "\u001b[2K\u009b\u202e\u061c"\nwatch:\n  - type: git'],
				[
					"a line that is not a field",
					"name: bad\n\u001b[2K\u009b\u202e\u061c",
				],
			]) {
				const p = writeWatcher(dir, "bad", frontmatter);
				let message = null;
				try {
					loadWatcher(p);
				} catch (e) {
					assert.ok(e instanceof WatcherError, label);
					message = e.message;
				}
				assert.ok(message, `${label}: must be rejected`);
				assert.match(message, /\\u001b\[2K\\u009b\\u202e\\u061c/, label);
				for (const ch of raw) {
					assert.equal(message.includes(ch), false, `${label}: ${message}`);
				}
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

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

	// "since:<ref>" becomes "<ref>..HEAD" on git's command line. A ref that
	// begins with "-" would be an option there: --output=<file> writes a file.
	it("git: a since: ref that begins with '-' is refused before git is run", () => {
		// No program is on this PATH. Had git been asked, the answer would be
		// "git log failed" and not the refusal.
		withEmptyPath(() => {
			for (const ref of [
				"--output=planted",
				"-n1",
				"--all",
				"-",
				"--end-of-options",
			]) {
				const r = runGitCheck(
					{ type: "git", pattern: "WIP", scope: `since:${ref}` },
					{ cwd: dir, state: {} },
				);
				assert.equal(r.pass, false, ref);
				assert.match(r.message, /^Refused: .*cannot begin with "-"$/, ref);
				// the ref is not repeated: the message goes to a terminal and a report
				if (ref !== "-") assert.equal(r.message.includes(ref), false, ref);
			}
		});
	});

	// A stand-in for git(1), shell builtins only: it notes every call in a
	// file and answers "log" with two commits. With BADI_TEST_GIT_OLD set it
	// behaves like a git older than 2.24, which does not know
	// --end-of-options.
	const GIT_STAND_IN = `#!/bin/sh
printf '%s\\n' "$*" >>"$BADI_TEST_GIT_CALLS"
if [ -n "$BADI_TEST_GIT_OLD" ]; then
	for arg in "$@"; do
		if [ "$arg" = "--end-of-options" ]; then
			echo "fatal: unrecognized argument: --end-of-options" >&2
			exit 128
		fi
	done
fi
printf '%s\\n' "1111111 first" "2222222 second WIP"
`;

	// Run fn with only the stand-in on PATH; returns what it noted.
	function withGitStandIn(fn, { old = false } = {}) {
		const bin = mkTmp();
		const calls = join(bin, "calls.txt");
		const prev = {
			PATH: process.env.PATH,
			BADI_TEST_GIT_CALLS: process.env.BADI_TEST_GIT_CALLS,
			BADI_TEST_GIT_OLD: process.env.BADI_TEST_GIT_OLD,
		};
		try {
			writeFileSync(join(bin, "git"), GIT_STAND_IN);
			chmodSync(join(bin, "git"), 0o755);
			process.env.PATH = bin;
			process.env.BADI_TEST_GIT_CALLS = calls;
			if (old) process.env.BADI_TEST_GIT_OLD = "1";
			else delete process.env.BADI_TEST_GIT_OLD;
			fn();
			return existsSync(calls)
				? readFileSync(calls, "utf-8").trim().split("\n")
				: [];
		} finally {
			for (const [key, value] of Object.entries(prev)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			rmSync(bin, { recursive: true, force: true });
		}
	}

	it("git: the range of a since: scope comes after --end-of-options", {
		skip: !POSIX,
	}, () => {
		const calls = withGitStandIn(() => {
			const r = runGitCheck(
				{ type: "git", pattern: "WIP", scope: "since:v1.0" },
				{ cwd: dir, state: {} },
			);
			assert.equal(r.pass, false);
			assert.match(r.message, /^1 commit matches/);
			assert.deepEqual(r.details, ["2222222 second WIP"]);
			// the other scopes are passed as before
			assert.equal(
				runGitCheck(
					{ type: "git", pattern: "nothing-like-it", scope: "last-3-commits" },
					{ cwd: dir, state: {} },
				).pass,
				true,
			);
			// a ref that only looks like an option further in is a ref
			runGitCheck(
				{ type: "git", pattern: "WIP", scope: "since:a--output=x" },
				{ cwd: dir, state: {} },
			);
		});
		assert.deepEqual(calls, [
			"log --pretty=%H %s --end-of-options v1.0..HEAD",
			"log --pretty=%H %s -3",
			"log --pretty=%H %s --end-of-options a--output=x..HEAD",
		]);
	});

	it("git: a git that does not know --end-of-options is asked again without it", {
		skip: !POSIX,
	}, () => {
		const calls = withGitStandIn(
			() => {
				const r = runGitCheck(
					{ type: "git", pattern: "WIP", scope: "since:v1.0" },
					{ cwd: dir, state: {} },
				);
				assert.equal(r.pass, false);
				assert.match(r.message, /^1 commit matches/);
				// the refusal does not depend on what git knows
				const refused = runGitCheck(
					{ type: "git", pattern: "WIP", scope: "since:--output=planted" },
					{ cwd: dir, state: {} },
				);
				assert.match(refused.message, /^Refused: /);
			},
			{ old: true },
		);
		assert.deepEqual(calls, [
			"log --pretty=%H %s --end-of-options v1.0..HEAD",
			"log --pretty=%H %s v1.0..HEAD",
		]);
	});

	// The last test runs the git that is installed, in a repository made for
	// it. runGitCheck starts git with this process's environment, so for that
	// time the environment keeps git to that repository and away from the
	// developer's configuration: no inherited GIT_* variable (a GIT_DIR set by
	// a hook would name the repository the tests are run from), an empty
	// global configuration, no system one.
	function withIsolatedGit(base, fn) {
		const home = join(base, "home");
		mkdirSync(home);
		writeFileSync(join(home, "gitconfig"), "");
		const saved = { ...process.env };
		for (const key of Object.keys(process.env)) {
			if (key.startsWith("GIT_")) delete process.env[key];
		}
		Object.assign(process.env, {
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: join(base, "xdg"),
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
			GIT_AUTHOR_NAME: "badi test",
			GIT_AUTHOR_EMAIL: "test@example.invalid",
			GIT_COMMITTER_NAME: "badi test",
			GIT_COMMITTER_EMAIL: "test@example.invalid",
		});
		try {
			return fn();
		} finally {
			for (const key of Object.keys(process.env)) {
				if (!(key in saved)) delete process.env[key];
			}
			Object.assign(process.env, saved);
		}
	}
	const hasGit =
		spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;

	it("git: with the installed git, a since: scope reads the range and writes nothing", {
		skip: !hasGit,
	}, () => {
		const base = mkTmp();
		const repo = join(base, "repo");
		try {
			mkdirSync(repo);
			withIsolatedGit(base, () => {
				const git = (...args) => {
					const r = spawnSync("git", args, { cwd: repo, encoding: "utf-8" });
					assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
				};
				git("init", "-q");
				git("commit", "-q", "--allow-empty", "-m", "first WIP");
				git("commit", "-q", "--allow-empty", "-m", "second");
				git("commit", "-q", "--allow-empty", "-m", "third WIP");

				// only the commits after the ref are looked at
				const since = runGitCheck(
					{ type: "git", pattern: "WIP", scope: "since:HEAD~2" },
					{ cwd: repo, state: {} },
				);
				assert.equal(since.pass, false, JSON.stringify(since));
				assert.match(since.message, /^1 commit matches/);
				assert.match(since.details[0], / third WIP$/);
				const calm = runGitCheck(
					{ type: "git", pattern: "first", scope: "since:HEAD~2" },
					{ cwd: repo, state: {} },
				);
				assert.equal(calm.pass, true, JSON.stringify(calm));

				// --output=<file> made git create "<file>..HEAD"
				const planted = join(base, "planted");
				const refused = runGitCheck(
					{ type: "git", pattern: "WIP", scope: `since:--output=${planted}` },
					{ cwd: repo, state: {} },
				);
				assert.equal(refused.pass, false);
				assert.match(refused.message, /^Refused: /);
				assert.deepEqual(readdirSync(base).sort(), ["home", "repo"]);
			});
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});

describe("printable", () => {
	it("quotes a value and leaves plain text as it is", () => {
		assert.equal(printable("npm test --silent"), '"npm test --silent"');
		assert.equal(printable("15m"), '"15m"');
		assert.equal(printable('say "hi" \\ bye'), '"say \\"hi\\" \\\\ bye"');
		assert.equal(printable(42), '"42"');
	});

	it("escapes what a terminal acts on, and what reorders or hides text", () => {
		for (const [ch, escaped] of [
			["\u001b", "\\u001b"],
			["\n", "\\n"],
			["\r", "\\r"],
			["\u0007", "\\u0007"],
			["\u007f", "\\u007f"],
			["\u009b", "\\u009b"],
			["\u061c", "\\u061c"],
			["\u200b", "\\u200b"],
			["\u200e", "\\u200e"],
			["\u200f", "\\u200f"],
			["\u2028", "\\u2028"],
			["\u202a", "\\u202a"],
			["\u202e", "\\u202e"],
			["\u2066", "\\u2066"],
			["\u2069", "\\u2069"],
			["\ufeff", "\\ufeff"],
		]) {
			assert.equal(printable(`a${ch}b`), `"a${escaped}b"`, escaped);
		}
		// letters of a script that is written right to left are text, not control
		assert.equal(printable("\u0627\u0644"), '"\u0627\u0644"');
	});

	it("printableMessage escapes the same characters without quoting", () => {
		assert.equal(
			printableMessage('open "/tmp/a\u001b[2K\u061cb\nc.md" failed'),
			'open "/tmp/a\\u001b[2K\\u061cb\\u000ac.md" failed',
		);
		assert.equal(printableMessage("plain — text"), "plain — text");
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
		// no log directory given: the output is discarded, not kept in /tmp
		assert.ok(
			r.plan.line.endsWith(" node --version >/dev/null 2>&1"),
			r.plan.line,
		);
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

	// An entry is found again by its "## " heading at the start of a line.
	it("an entry appended to a report without a final newline starts on its own line", () => {
		const dir = mkTmp();
		try {
			const reports = join(dir, ...REPORT_DIR.split("/"));
			const report = join(reports, "cut.md");
			const watcher = {
				name: "cut",
				description: "",
				reportTo: `${REPORT_DIR}/cut.md`,
			};
			const alert = [
				{ check: { type: "pin" }, pass: false, message: "stopped" },
			];
			mkdirSync(reports, { recursive: true });
			// edited by hand, or cut short: the last line is not ended
			const before = "# Watcher Report: cut\n\nsome note without an end";
			writeFileSync(report, before);
			writeReport(watcher, alert, "alert", dir);
			const after = readFileSync(report, "utf-8");
			assert.match(
				after.slice(before.length),
				/^\n## \d{4}-\d{2}-\d{2} \d{2}:\d{2} — ALERT\n- \[FAIL\] pin: stopped\n\n$/,
			);
			assert.equal(after.startsWith(before), true);
			const entries = readRecentEntries(report, 24 * 3600 * 1000);
			assert.equal(entries.length, 1);
			assert.equal(entries[0].overall, "alert");
			assert.deepEqual(entries[0].lines, ["- [FAIL] pin: stopped"]);

			// a report that ends in a newline gets no blank line it did not have
			writeReport(watcher, alert, "alert", dir);
			const twice = readFileSync(report, "utf-8");
			assert.match(
				twice.slice(after.length),
				/^## \d{4}-\d{2}-\d{2} \d{2}:\d{2} — ALERT\n/,
			);
			assert.equal(readRecentEntries(report, 24 * 3600 * 1000).length, 2);

			// an empty report file is not given a leading blank line either
			writeFileSync(report, "");
			writeReport(watcher, alert, "alert", dir);
			assert.match(readFileSync(report, "utf-8"), /^## \d{4}-/);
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
				(e) =>
					e instanceof WatcherError && /is a symbolic link/.test(e.message),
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
					(e) =>
						e instanceof WatcherError && /is a symbolic link/.test(e.message),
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

	it("refuses a link that stays inside the reports directory", {
		skip: noSymlinks,
	}, () => {
		const dir = mkTmp();
		try {
			const reports = join(dir, ...REPORT_DIR.split("/"));
			mkdirSync(join(reports, "real"), { recursive: true });
			writeFileSync(join(reports, "other.md"), "keep\n");
			symlinkSync("other.md", join(reports, "a.md"));
			symlinkSync("real", join(reports, "sub"));
			for (const name of ["a.md", "sub/new.md"]) {
				assert.throws(
					() =>
						writeReport(
							{
								name: "a",
								description: "",
								reportTo: `${REPORT_DIR}/${name}`,
							},
							[],
							"alert",
							dir,
						),
					(e) =>
						e instanceof WatcherError && /is a symbolic link/.test(e.message),
				);
			}
			assert.equal(readFileSync(join(reports, "other.md"), "utf-8"), "keep\n");
			assert.deepEqual(readdirSync(join(reports, "real")), []);
		} finally {
			rmSync(dir, { recursive: true, force: true });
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
				e instanceof WatcherError && /is a symbolic link/.test(e.message);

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
						(e) =>
							e instanceof WatcherError && /is a symbolic link/.test(e.message),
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
	[ -f "$BADI_TEST_CRONTAB" ] || { echo "crontab: no crontab for tester" >&2; exit 1; }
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
		// The two templates as watchers of the project, whether or not init
		// brings them along.
		cpSync(
			resolve(__dirname, "..", ".claude", "watchers"),
			join(dir, ".claude", "watchers"),
			{ recursive: true },
		);
	});

	afterEach(() => {
		rmSync(base, { recursive: true, force: true });
	});

	it("agent list shows the watchers of the project", () => {
		const out = badi(["agent", "list"]);
		assert.match(out, /project-health/);
		assert.match(out, /deploy-watchdog/);
	});

	it("agent list shows `every` quoted, the way text from a watcher file is shown", () => {
		writeWatcher(
			dir,
			"nightly",
			'name: nightly\nevery: "cron:0 3 * * *"\nwatch:\n  - type: file\n    path: "package.json"',
		);
		const out = badi(["agent", "list"]);
		assert.match(out, /project-health\s+\[not installed\] "15m"\s+4 watch/);
		assert.match(out, /deploy-watchdog\s+\[not installed\] "5m"\s+2 watch/);
		assert.match(
			out,
			/nightly\s+\[not installed\] "cron:0 3 \* \* \*" 1 watch/,
		);
	});

	it("agent list and a failed install print nothing of a broken watcher file as it is", () => {
		const raw = ["\u001b[2K", "\u009b", "\u202e", "\u061c"];
		writeWatcher(
			dir,
			"hostile",
			'name: hostile\nevery: "cron:* * * * *\u001b[2K\u009b\u202e\u061c"\nwatch:\n  - type: file\n    path: "package.json"',
		);
		const out = badi(["agent", "list"]);
		assert.match(
			out,
			/hostile {2}\(corrupt: Invalid every format: "cron:\* \* \* \* \*\\u001b\[2K\\u009b\\u202e\\u061c"/,
		);
		// the other watchers are still listed
		assert.match(out, /project-health/);
		let err = null;
		try {
			badi(["agent", "install", "hostile", "--dry-run"]);
		} catch (e) {
			err = e;
		}
		assert.ok(err, "install must not succeed");
		assert.equal(err.status, 1);
		assert.match(err.stderr, /Invalid every format: "cron:/);
		for (const ch of raw) {
			assert.equal(out.includes(ch), false, JSON.stringify(out));
			assert.equal(err.stderr.includes(ch), false, JSON.stringify(err.stderr));
			assert.equal(err.stdout.includes(ch), false, JSON.stringify(err.stdout));
		}
	});

	it("agent list escapes the name of a file in the watchers directory", {
		skip: !POSIX,
	}, () => {
		// a file name is the repository's choice too
		writeFileSync(
			join(dir, ".claude", "watchers", "odd\u001b[2Kname\u202e.md"),
			"no frontmatter\n",
		);
		const out = badi(["agent", "list"]);
		assert.match(out, /"odd\\u001b\[2Kname\\u202e" {2}\(corrupt: /);
		assert.equal(out.includes("\u001b[2K"), false, JSON.stringify(out));
		assert.equal(out.includes("\u202e"), false, JSON.stringify(out));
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
