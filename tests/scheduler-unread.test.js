// A scheduler that cannot be asked, a table that is not UTF-8, and a job that
// cannot be unloaded. Every tool is a stand-in: a function passed as `run`, or
// a script on a private PATH with a private home.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import cron from "../lib/schedulers/cron.js";
import launchd from "../lib/schedulers/launchd.js";
import systemd from "../lib/schedulers/systemd.js";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const POSIX = process.platform !== "win32";
const MARKER = "# badi-watcher:web";

// BADI_TEST_CRON_READ replaces the answer of `crontab -l`.
const CRONTAB = `#!/bin/sh
case "$1" in
-l)
	[ -z "$BADI_TEST_CRON_READ" ] || eval "$BADI_TEST_CRON_READ"
	[ -f "$BADI_TEST_CRONTAB" ] || { echo "no crontab for tester" >&2; exit 1; }
	exec /bin/cat "$BADI_TEST_CRONTAB"
	;;
-) exec /bin/cat >"$BADI_TEST_CRONTAB" ;;
*) exit 2 ;;
esac
`;

const saved = { ...process.env };
let base;
let home;
let project;
let table;
beforeEach(() => {
	base = realpathSync.native(mkdtempSync(join(tmpdir(), "badi-unread-")));
	home = join(base, "home");
	project = join(base, "project");
	table = join(base, "crontab.txt");
	for (const d of ["home", "bin", "project/.claude/watchers"]) {
		mkdirSync(join(base, d), { recursive: true });
	}
	const standIn = join(base, "bin", "crontab");
	writeFileSync(standIn, CRONTAB);
	chmodSync(standIn, 0o755);
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	process.env.PATH = join(base, "bin");
	process.env.BADI_TEST_CRONTAB = table;
	assert.equal(homedir(), home); // the adapters write below it
	writeFileSync(
		join(project, ".claude", "watchers", "web.md"),
		'---\nname: web\nevery: 15m\nwatch:\n  - type: file\n    path: "a"\n---\n',
	);
});
afterEach(() => {
	for (const key of ["HOME", "USERPROFILE", "PATH", "BADI_TEST_CRONTAB"]) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
	rmSync(base, { recursive: true, force: true });
});

function agent(args, read = "") {
	return spawnSync(process.execPath, [CLI, "agent", ...args], {
		cwd: project,
		encoding: "utf-8",
		timeout: 60000,
		env: {
			...process.env,
			XDG_CONFIG_HOME: join(home, ".config"),
			BADI_STATE_HOME: join(base, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
			BADI_TEST_CRON_READ: read,
		},
	});
}
const installWithCron = () => {
	const r = agent(["install", "web", "--scheduler", "cron", "--yes"]);
	assert.equal(r.status, 0, r.stderr);
};

const job = (over = {}) => ({
	name: "web",
	cmd: "/usr/bin/node",
	args: ["badi.js", "agent", "run", "web"],
	cwd: "/tmp",
	intervalSeconds: 900,
	...over,
});

describe("a crontab that cannot be read", { skip: !POSIX }, () => {
	for (const [label, read] of [
		["exit 1", "echo 'Permission denied' >&2; exit 1"],
		["exit 2", "exit 2"],
		["exit 127", "exit 127"],
		["a signal", "kill -9 $$"],
	]) {
		it(`${label}: uninstall and remove say they cannot tell, exit 1`, () => {
			installWithCron();
			const before = readFileSync(table);
			const un = agent(["uninstall", "web"], read);
			assert.equal(un.status, 1, un.stdout);
			assert.match(
				un.stderr,
				/Cannot tell whether 'web' is registered with cron/,
			);
			assert.doesNotMatch(un.stdout, /no installed scheduler/);

			const rm = agent(["remove", "web"], read);
			assert.equal(rm.status, 1);
			assert.match(rm.stdout, /web\.md deleted/);
			assert.match(rm.stderr, /the crontab was not changed/);
			assert.doesNotMatch(rm.stderr, /nothing was changed/);
			assert.deepEqual(readFileSync(table), before);
		});
	}

	it("list says it is unknown, once why, and keeps the notes about the pin", () => {
		installWithCron();
		const file = join(project, ".claude", "watchers", "web.md");
		writeFileSync(
			join(project, ".claude", "watchers", "other.md"),
			readFileSync(file, "utf-8").replace("name: web", "name: other"),
		);
		writeFileSync(file, `${readFileSync(file, "utf-8")}\nedited\n`);
		const r = agent(["list"], "echo 'Permission denied' >&2; exit 1");
		assert.equal(r.status, 0);
		assert.doesNotMatch(r.stdout, /not installed/);
		assert.match(
			r.stdout,
			/web\s+\[unknown: cron could not be read\].*changed since install/,
		);
		assert.match(
			r.stdout,
			/other\s+\[unknown: cron could not be read\].*no pin/,
		);
		assert.equal(r.stderr.match(/Permission denied/g).length, 1);
	});

	it("is not taken for a machine without cron; a missing program is", () => {
		assert.equal(cron.isAvailable(), true);
		rmSync(join(base, "bin", "crontab"));
		assert.equal(cron.isAvailable(), false);
		const r = agent(["uninstall", "web"]);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /no installed scheduler/);
	});

	it("is named although launchd had the job and was cleaned up", {
		skip: process.platform !== "darwin",
	}, () => {
		const launchctl = join(base, "bin", "launchctl");
		writeFileSync(launchctl, "#!/bin/sh\nexit 0\n");
		chmodSync(launchctl, 0o755);
		installWithCron();
		const both = agent(["install", "web", "--scheduler", "launchd", "--yes"]);
		assert.equal(both.status, 0, both.stderr);
		const r = agent(["uninstall", "web"], "exit 1");
		assert.equal(r.status, 1);
		assert.match(r.stdout, /- launchd: cleaned up/);
		assert.match(r.stderr, /Cannot tell .* with cron/);
	});

	it("a program that does not answer is stopped after 10 seconds", () => {
		const start = Date.now();
		const r = agent(["uninstall", "web"], "exec /bin/sleep 40");
		const took = Date.now() - start;
		assert.equal(r.status, 1, r.stderr);
		assert.match(r.stderr, /crontab read failed.*no answer within 10 seconds/);
		assert.ok(took > 9000 && took < 30000, String(took));
	});
});

describe("cron adapter with a stand-in run", () => {
	const answer = (over) => ({
		status: 0,
		signal: null,
		stdout: Buffer.alloc(0),
		stderr: Buffer.alloc(0),
		...over,
	});

	it("puts a time limit on every call, a longer one on a write", () => {
		const seen = [];
		const run = (_cmd, args, opts) => {
			seen.push([args[0], opts.timeout, opts.killSignal]);
			return answer({ stdout: Buffer.from(`${MARKER}\n`) });
		};
		cron.install(job(), { run });
		cron.uninstall({ name: "web" }, { run });
		cron.isInstalled({ name: "web" }, { run });
		cron.describe({ name: "web" }, { run });
		assert.deepEqual(
			seen.map(([arg]) => arg),
			["-l", "-", "-l", "-", "-l", "-l"],
		);
		for (const [arg, timeout, signal] of seen) {
			assert.equal(timeout, arg === "-" ? 120000 : 10000);
			assert.equal(signal, "SIGKILL");
		}
	});

	it("a write that is ended by the limit says what to look at, and no more", {
		skip: !POSIX,
	}, () => {
		// The stand-in program replaces the table and then does not end. Only
		// this test's limit is short, the adapter's own is in the message.
		const program = join(base, "bin", "crontab");
		writeFileSync(
			program,
			CRONTAB.replace(
				'-) exec /bin/cat >"$BADI_TEST_CRONTAB" ;;',
				'-) /bin/cat >"$BADI_TEST_CRONTAB"; exec /bin/sleep 40 ;;',
			),
		);
		const run = (_cmd, args, opts) =>
			spawnSync(program, args, {
				...opts,
				timeout: args[0] === "-" ? 2000 : opts.timeout,
			});
		assert.throws(
			() => cron.install(job(), { run }),
			(e) => {
				assert.match(e.message, /did not finish within 120 seconds/);
				assert.match(e.message, /permission dialog may have been waiting/);
				assert.match(e.message, /Look at "crontab -l" before you try again/);
				assert.doesNotMatch(e.message, /not changed|unchanged/);
				return true;
			},
		);
		assert.match(readFileSync(table, "utf-8"), /# badi-watcher:web/);
	});

	it("'no crontab' counts only when every line says so", () => {
		const calls = [];
		const saying = (text) => (_cmd, args) => {
			calls.push(args[0]);
			return answer({ status: 1, stderr: Buffer.from(text) });
		};
		const none = "crontab: no crontab for tester\n";
		assert.equal(
			cron.isInstalled({ name: "web" }, { run: saying(`\n${none}\r\n`) }),
			false,
		);
		calls.length = 0;
		for (const text of [
			`crontab: cannot read /var/cron/tabs/tester: I/O error\n${none}`,
			`${none}crontab: I/O error\n`,
			"",
		]) {
			assert.throws(
				() => cron.install(job(), { run: saying(text) }),
				/crontab read failed/,
			);
		}
		assert.deepEqual(calls, ["-l", "-l", "-l"]); // nothing was written
	});
});

describe("the bytes of the user's crontab", { skip: !POSIX }, () => {
	it("survive install and uninstall, whatever their encoding", () => {
		// latin1 e-acute; UTF-8 a-grave, whose last byte alone is a no-break
		// space in latin1; blank lines at the end
		const own = Buffer.concat([
			Buffer.from("0 1 * * * echo caf"),
			Buffer.from([0xe9, 0x0a]),
			Buffer.from("0 2 * * * echo voil\u00e0\n\n"),
		]);
		writeFileSync(table, own);
		installWithCron();
		const installed = readFileSync(table);
		assert.deepEqual(installed.subarray(0, own.length), own);
		assert.match(installed.toString("latin1"), /# badi-watcher:web\n\*\/15/);
		const r = agent(["uninstall", "web"]);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(readFileSync(table), own);
	});

	it("a last line without a newline stays a line of its own", () => {
		writeFileSync(table, "0 2 * * * echo voil\u00e0");
		cron.install(job());
		assert.ok(
			readFileSync(table, "utf-8").startsWith(
				`0 2 * * * echo voil\u00e0\n${MARKER}\n`,
			),
		);
	});

	it("a project path that is not ASCII is written as UTF-8", () => {
		cron.install(job({ cwd: "/tmp/\u00f6rnek-\u65e5" }));
		assert.match(readFileSync(table, "utf-8"), /cd '?\/tmp\/\u00f6rnek-\u65e5/);
		assert.match(cron.describe({ name: "web" }).entry, /\u00f6rnek-\u65e5/);
	});
});

describe("a job that cannot be unloaded", () => {
	const place = (...paths) => {
		for (const p of paths) {
			mkdirSync(join(home, p, ".."), { recursive: true });
			writeFileSync(join(home, p), "x");
		}
	};
	const PLIST = "Library/LaunchAgents/com.badi.watcher.web.plist";
	const TIMER = ".config/systemd/user/badi-watcher-web.timer";
	const failing = (answers) => (_cmd, args) => {
		const verb = args[0] === "--user" ? args[1] : args[0];
		const [status, stderr] = answers[verb] ?? [0, ""];
		return { status, stderr, stdout: "" };
	};

	for (const [adapter, file, answers, warns] of [
		[
			launchd,
			PLIST,
			{ bootout: [5, "Boot-out failed: 5: Input/output error"] },
			/bootout failed \(exit 5: Boot-out failed: 5/,
		],
		[
			launchd,
			PLIST,
			{
				bootout: [5, "Boot-out failed: 5: Input/output error"],
				print: [113, 'Could not find service "x" in domain'],
			},
			null,
		],
		[
			launchd,
			PLIST,
			{ bootout: [3, "Boot-out failed: 3: No such process"] },
			null,
		],
		[launchd, PLIST, {}, null],
		[
			systemd,
			TIMER,
			{
				disable: [1, "Failed to connect to bus: No such file or directory"],
			},
			/disable failed \(exit 1: Failed to connect to bus/,
		],
		[
			systemd,
			TIMER,
			{
				disable: [
					1,
					"Failed to disable unit: Unit file badi-watcher-web.timer does not exist.",
				],
			},
			null,
		],
		[
			systemd,
			TIMER,
			{
				disable: [
					5,
					"Failed to stop badi-watcher-web.timer: Unit badi-watcher-web.timer not loaded.",
				],
			},
			null,
		],
		[systemd, TIMER, {}, null],
	]) {
		const said = Object.values(answers).map(([, text]) => text);
		it(`${adapter.id}, ${said.join(" + ") || "success"}: ${warns ? "a warning" : "no warning"}`, {
			skip: adapter === launchd && !process.getuid,
		}, () => {
			place(file);
			const r = adapter.uninstall({ name: "web" }, { run: failing(answers) });
			assert.equal(r.existed, true);
			assert.equal(existsSync(join(home, file)), false);
			if (warns) assert.match(r.warning, warns);
			else assert.equal(r.warning, null);
		});
	}

	it("uninstall shows the warning instead of 'cleaned up'", {
		skip: process.platform !== "darwin",
	}, () => {
		const launchctl = join(base, "bin", "launchctl");
		writeFileSync(launchctl, "#!/bin/sh\necho 'no luck' >&2\nexit 5\n");
		chmodSync(launchctl, 0o755);
		place(PLIST);
		const r = agent(["uninstall", "web"]);
		assert.equal(r.status, 0, r.stderr);
		assert.doesNotMatch(r.stdout, /cleaned up/);
		assert.match(
			r.stderr,
			/launchd: .*could not be unloaded: .*exit 5: no luck/,
		);
	});
});
