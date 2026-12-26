// The scheduler adapters write a job into the user's crontab / LaunchAgents /
// systemd units / Task Scheduler. These tests cover what is allowed into such
// a job, and what a scheduled run is allowed to execute afterwards.
//
// Nothing here can reach the developer's own scheduler, home or config:
// - adapters are called in-process only with dryRun, or with input they must
//   reject before doing anything;
// - every CLI run gets HOME, USERPROFILE, BADI_STATE_HOME and XDG_CONFIG_HOME
//   inside the test's temporary directory;
// - every CLI run that can reach an adapter gets a PATH that is a temporary
//   directory holding nothing, or only a stand-in `crontab` script that reads
//   and writes one file in that directory. The real install path is tested
//   against that stand-in.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	accessSync,
	appendFileSync,
	chmodSync,
	constants,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import cron, { removeMarkedLines } from "../lib/schedulers/cron.js";
import { findInstalled } from "../lib/schedulers/index.js";
import launchd from "../lib/schedulers/launchd.js";
import systemd from "../lib/schedulers/systemd.js";
import taskscheduler from "../lib/schedulers/taskscheduler.js";
import {
	assertInstallOptions,
	assertJobName,
	INVALID_INTERVAL,
	isValidJobName,
	shQuote,
} from "../lib/schedulers/validate.js";
import { loadWatcher, runWatcher } from "../lib/watchers/index.js";
import {
	forgetRefusal,
	lastRefusal,
	pinnedNames,
	pinState,
	pinWatcher,
	readPinned,
	readWatcherFile,
	rememberRefusal,
	unpinWatcher,
} from "../lib/watchers/pin.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
const POSIX = process.platform !== "win32";
const ADAPTERS = [launchd, systemd, cron, taskscheduler];
const GOOD = {
	name: "health",
	cmd: "/usr/local/bin/node",
	args: ["/opt/badi/bin/badi.js", "agent", "run", "health", "--scheduled"],
	cwd: "/tmp/project",
	intervalSeconds: 900,
	logDir: "/tmp/logs",
};
const BAD_NAMES = [
	"../x",
	"../../x",
	"a/b",
	"a\\b",
	"a b",
	"a\nb",
	".hidden",
	"-leading-hyphen",
	"name.with.dots",
	"",
	"x".repeat(65),
	null,
	undefined,
	42,
];

// ─── Sandbox: a project plus everything a CLI run may touch ───

// Stand-in for crontab(1). It reads and writes the one file named by
// BADI_TEST_CRONTAB and uses shell builtins only, so it works on a PATH that
// holds nothing else.
const CRONTAB_STAND_IN = `#!/bin/sh
case "$1" in
-l)
	[ -z "$BADI_TEST_CRONTAB_UNREADABLE" ] || { echo "$BADI_TEST_CRONTAB_UNREADABLE" >&2; exit 1; }
	[ -f "$BADI_TEST_CRONTAB" ] || { echo "crontab: no crontab for tester" >&2; exit 1; }
	while IFS= read -r line || [ -n "$line" ]; do
		printf '%s\\n' "$line"
	done <"$BADI_TEST_CRONTAB"
	;;
-)
	[ -z "$BADI_TEST_CRONTAB_FAIL" ] || exit 1
	while IFS= read -r line || [ -n "$line" ]; do
		printf '%s\\n' "$line"
	done >"$BADI_TEST_CRONTAB"
	;;
*)
	exit 2
	;;
esac
`;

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

function sandbox() {
	// Resolved the way the pin resolves the project root (by the OS), so the
	// paths compared below are spelled the same.
	const base = realpathSync.native(mkdtempSync(join(tmpdir(), "badi-sched-")));
	const sb = {
		base,
		dir: join(base, "project"),
		home: join(base, "home"),
		state: join(base, "state"),
		xdg: join(base, "xdg"),
		// PATH for runs that can reach a scheduler adapter: nothing in it
		// unless the test adds the crontab stand-in.
		bin: join(base, "bin"),
		// PATH for runs that execute a shell check: bash and nothing else.
		shbin: join(base, "shbin"),
		crontab: join(base, "crontab.txt"),
	};
	mkdirSync(join(sb.dir, ".claude", "watchers"), { recursive: true });
	for (const d of [sb.home, sb.state, sb.xdg, sb.bin, sb.shbin]) mkdirSync(d);
	if (POSIX) {
		const bash = which("bash");
		if (bash) symlinkSync(bash, join(sb.shbin, "bash"));
	}
	return sb;
}

function cleanup(sb) {
	rmSync(sb.base, { recursive: true, force: true });
}

function sealedEnv(sb, { withShell = false, extra = {} } = {}) {
	const env = { ...process.env };
	// Windows keeps its own spelling of the name; leave one PATH only.
	let inherited = "";
	for (const key of Object.keys(env)) {
		if (key.toLowerCase() === "path") {
			inherited = env[key];
			delete env[key];
		}
	}
	// A shell check needs bash. Where a link to it cannot be made (Windows),
	// the run keeps the inherited PATH; such runs are `agent run` only, which
	// reaches no scheduler adapter.
	const shellPath = POSIX ? sb.shbin : inherited;
	return Object.assign(env, {
		HOME: sb.home,
		USERPROFILE: sb.home,
		BADI_STATE_HOME: sb.state,
		XDG_CONFIG_HOME: sb.xdg,
		BADI_NO_UPDATE_NOTIFIER: "1",
		BADI_TELEMETRY: "off",
		BADI_TEST_CRONTAB: sb.crontab,
		PATH: withShell ? shellPath : sb.bin,
		...extra,
	});
}

function badi(sb, args, opts = {}) {
	return spawnSync(process.execPath, [...(opts.nodeArgs || []), CLI, ...args], {
		cwd: sb.dir,
		encoding: "utf-8",
		timeout: 30000,
		env: sealedEnv(sb, opts),
		input: opts.input,
	});
}

// Options for badi(): make the run believe its stdin is a terminal and type
// `answer` at it. The test runner has no terminal, and the y/N prompt of
// `agent install` is only shown on one.
function atATerminal(sb, answer, opts = {}) {
	const preload = join(sb.base, "stdin-is-a-tty.cjs");
	writeFileSync(
		preload,
		'Object.defineProperty(process.stdin, "isTTY", { value: true });\n',
	);
	return { ...opts, nodeArgs: ["--require", preload], input: `${answer}\n` };
}

// Loaded into a CLI run with --require: the moment the run has finished its
// first read of the watcher file (the descriptor is closed), the file is
// replaced. This is the pull that lands in the middle of a run, made to
// happen every time instead of once in a million runs.
const SWAP_AFTER_FIRST_READ = `
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const target = process.env.BADI_TEST_SWAP_FILE;
const open = fs.openSync;
const close = fs.closeSync;
let watched = null;
let swapped = false;
fs.openSync = function (path, ...rest) {
	const fd = open.call(this, path, ...rest);
	if (!swapped && watched === null && path === target) watched = fd;
	return fd;
};
fs.closeSync = function (fd) {
	const result = close.call(this, fd);
	if (!swapped && fd === watched) {
		swapped = true;
		fs.writeFileSync(target, fs.readFileSync(process.env.BADI_TEST_SWAP_WITH));
	}
	return result;
};
syncBuiltinESMExports();
`;

// Options for badi(): replace the watcher file by `replacement` right after
// the run has read it once.
function swapAfterFirstRead(sb, name, replacement, opts = {}) {
	const preload = join(sb.base, "swap-after-first-read.cjs");
	const next = join(sb.base, "swap-with.md");
	writeFileSync(preload, SWAP_AFTER_FIRST_READ);
	writeFileSync(next, replacement);
	return {
		...opts,
		nodeArgs: ["--require", preload],
		extra: {
			...opts.extra,
			BADI_TEST_SWAP_FILE: watcherFile(sb, name),
			BADI_TEST_SWAP_WITH: next,
		},
	};
}

function addCrontabStandIn(sb) {
	const file = join(sb.bin, "crontab");
	writeFileSync(file, CRONTAB_STAND_IN);
	chmodSync(file, 0o755);
}

function watcherFile(sb, name) {
	return join(sb.dir, ".claude", "watchers", `${name}.md`);
}

function writeWatcher(sb, name, lines) {
	const file = watcherFile(sb, name);
	writeFileSync(file, `---\n${lines.join("\n")}\n---\n`);
	return file;
}

// A watcher whose only check writes a marker file, using shell builtins.
function shellWatcher(sb, name, marker) {
	return writeWatcher(sb, name, [
		`name: ${name}`,
		"every: 15m",
		"watch:",
		"  - type: shell",
		`    command: ": > '${marker}'"`,
	]);
}

// A watcher that needs no program at all: one file check.
function calmWatcher(sb, name = "calm", extra = []) {
	writeFileSync(join(sb.dir, "package.json"), "{}\n");
	return writeWatcher(sb, name, [
		`name: ${name}`,
		"every: 15m",
		...extra,
		"watch:",
		"  - type: file",
		'    path: "package.json"',
	]);
}

// Run fn with this process pointed at the sandbox's state directory, the one
// the CLI runs of the same test read.
function withState(sb, fn) {
	const prev = process.env.BADI_STATE_HOME;
	process.env.BADI_STATE_HOME = sb.state;
	try {
		return fn();
	} finally {
		if (prev === undefined) delete process.env.BADI_STATE_HOME;
		else process.env.BADI_STATE_HOME = prev;
	}
}

function pinFiles(sb) {
	const dir = join(sb.state, "watcher-pins");
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter(
		(f) => f.endsWith(".json") && !f.endsWith(".refused.json"),
	);
}

function reportsDir(sb) {
	return join(sb.dir, ".claude", "workspace", "watcher-reports");
}

function reportOf(sb, name) {
	const file = join(reportsDir(sb), `${name}.md`);
	return existsSync(file) ? readFileSync(file, "utf-8") : "";
}

// Put a plain file where the reports directory should be: from then on no
// report can be created or appended to.
function blockReports(sb) {
	mkdirSync(join(sb.dir, ".claude", "workspace"), { recursive: true });
	writeFileSync(reportsDir(sb), "in the way\n");
}

function alertCount(report) {
	return (report.match(/^## .* — ALERT$/gm) || []).length;
}

describe("scheduler input validation", () => {
	it("accepts plain watcher names", () => {
		for (const name of [
			"a",
			"health",
			"project-health",
			"API-2",
			"x".repeat(64),
		]) {
			assert.equal(isValidJobName(name), true, name);
		}
	});

	it("rejects anything that is not letters, digits and hyphens", () => {
		for (const name of BAD_NAMES) {
			assert.equal(isValidJobName(name), false, JSON.stringify(name));
			assert.throws(() => assertJobName(name), /Invalid watcher name/);
		}
	});

	it("accepts a well-formed install request", () => {
		assert.equal(assertInstallOptions(GOOD), GOOD);
	});

	for (const [label, patch, expected] of [
		["a relative working directory", { cwd: "project" }, /absolute path/],
		[
			"a newline in the working directory",
			{ cwd: "/tmp/a\n* * * * * id" },
			/control characters/,
		],
		[
			"a carriage return in the working directory",
			{ cwd: "/tmp/a\rb" },
			/control characters/,
		],
		[
			"a NUL in the working directory",
			{ cwd: "/tmp/a\0b" },
			/control characters/,
		],
		[
			"a working directory that ends in a backslash",
			{ cwd: "/tmp/app\\" },
			/cannot end in whitespace or a backslash/,
		],
		[
			"a working directory that ends in a space",
			{ cwd: "/tmp/app " },
			/cannot end in whitespace or a backslash/,
		],
		["a relative log directory", { logDir: "logs" }, /absolute path/],
		[
			"a newline in an argument",
			{ args: ["run\nExecStartPre=/bin/id"] },
			/control characters/,
		],
		["a non-array args", { args: "run" }, /array/],
		["an empty command", { cmd: "" }, /command/],
		["a fractional interval", { intervalSeconds: 90.5 }, /interval/],
		["an interval below one minute", { intervalSeconds: 10 }, /interval/],
		[
			"an interval above 31 days",
			{ intervalSeconds: 31 * 24 * 3600 + 1 },
			/interval/,
		],
		["a non-numeric interval", { intervalSeconds: "900; id" }, /interval/],
		["a missing interval", { intervalSeconds: undefined }, /interval/],
	]) {
		it(`rejects ${label}`, () => {
			assert.throws(
				() => assertInstallOptions({ ...GOOD, ...patch }),
				expected,
			);
		});
	}

	it("accepts the longest interval and marks an interval error as such", () => {
		const longest = { ...GOOD, intervalSeconds: 31 * 24 * 3600 };
		assert.equal(assertInstallOptions(longest), longest);
		assert.throws(
			() => assertInstallOptions({ ...GOOD, intervalSeconds: 3_600_000 }),
			(e) => e.code === INVALID_INTERVAL,
		);
		// the other rejections do not carry that code
		assert.throws(
			() => assertInstallOptions({ ...GOOD, cwd: "project" }),
			(e) => e.code !== INVALID_INTERVAL,
		);
	});

	it("a working directory with a backslash or a space inside is fine", () => {
		for (const cwd of ["/tmp/my project", "/tmp/a\\b"]) {
			assert.equal(assertInstallOptions({ ...GOOD, cwd }).cwd, cwd);
		}
	});

	it("shQuote leaves plain words bare and neutralizes everything else", () => {
		assert.equal(shQuote("/usr/bin/node"), "/usr/bin/node");
		assert.equal(shQuote("my project"), "'my project'");
		assert.equal(shQuote("a;id"), "'a;id'");
		assert.equal(shQuote("$(id)"), "'$(id)'");
		assert.equal(shQuote("it's"), "'it'\\''s'");
		// what a shell makes of the quoted form is the original word again
		if (POSIX) {
			for (const word of [
				"my project",
				"a;id",
				"$(id)",
				"it's",
				"`id`",
				'say "hi"',
				"A=b",
			]) {
				const r = spawnSync("sh", ["-c", `printf %s ${shQuote(word)}`], {
					encoding: "utf-8",
				});
				assert.equal(r.stdout, word);
			}
		}
	});

	it("shQuote quotes a word with '=': bare, it would be an assignment", () => {
		assert.equal(
			shQuote("NODE_OPTIONS=--require=/tmp/x.js"),
			"'NODE_OPTIONS=--require=/tmp/x.js'",
		);
		const { plan } = cron.install(
			{ ...GOOD, cmd: "/opt/a=b/node" },
			{ dryRun: true },
		);
		assert.ok(plan.line.includes(" && '/opt/a=b/node' "), plan.line);
	});
});

describe("every adapter validates its own input", () => {
	for (const adapter of ADAPTERS) {
		it(`${adapter.id}: install rejects a name that is not a plain name`, () => {
			for (const name of ["../../x", "a/b", "a\nb"]) {
				assert.throws(
					() => adapter.install({ ...GOOD, name }, { dryRun: true }),
					/Invalid watcher name/,
				);
			}
		});

		it(`${adapter.id}: install rejects a working directory with a newline`, () => {
			assert.throws(
				() =>
					adapter.install(
						{ ...GOOD, cwd: "/tmp/x\n* * * * * touch /tmp/owned" },
						{ dryRun: true },
					),
				/control characters/,
			);
		});

		it(`${adapter.id}: install rejects a working directory that ends in a backslash or whitespace`, () => {
			for (const cwd of ["/srv/app\\", "/srv/app ", "/srv/app\u00a0"]) {
				assert.throws(
					() => adapter.install({ ...GOOD, cwd }, { dryRun: true }),
					/cannot end in whitespace or a backslash/,
				);
			}
		});

		it(`${adapter.id}: install rejects an interval above 31 days`, () => {
			assert.throws(
				() =>
					adapter.install(
						{ ...GOOD, intervalSeconds: 3_600_000 },
						{ dryRun: true },
					),
				/Invalid interval/,
			);
		});

		it(`${adapter.id}: uninstall / isInstalled / describe reject a path-like name`, () => {
			for (const name of ["../../x", "../../../Preferences/com.example.app"]) {
				assert.throws(
					() => adapter.uninstall({ name }, { dryRun: true }),
					/Invalid watcher name/,
				);
				assert.throws(
					() => adapter.isInstalled({ name }),
					/Invalid watcher name/,
				);
				assert.throws(() => adapter.describe({ name }), /Invalid watcher name/);
			}
		});
	}

	it("findInstalled fails loudly instead of reporting 'not installed'", () => {
		assert.throws(() => findInstalled("../../x"), /Invalid watcher name/);
	});
});

describe("cron adapter", () => {
	it("quotes the working directory and every word of the command", () => {
		const { plan } = cron.install(
			{
				...GOOD,
				cwd: "/tmp/my project; touch /tmp/owned",
				args: ["/opt/badi/bin/badi.js", "agent", "run", "health", "$(id)"],
			},
			{ dryRun: true },
		);
		assert.ok(
			plan.line.includes("cd '/tmp/my project; touch /tmp/owned' && "),
			plan.line,
		);
		assert.ok(plan.line.includes(" '$(id)' "), plan.line);
		assert.match(plan.line, /^\*\/15 \* \* \* \* /);
	});

	it("escapes % (cron turns a bare one into a newline)", () => {
		const { plan } = cron.install(
			{ ...GOOD, cwd: "/tmp/100%done" },
			{ dryRun: true },
		);
		assert.ok(plan.line.includes("100\\%done"), plan.line);
		assert.doesNotMatch(plan.line, /[^\\]%/);
	});

	it("escapes every %, and quotes the log path", () => {
		const { plan } = cron.install(
			{ ...GOOD, cwd: "/tmp/50%/100%done", logDir: "/tmp/my logs; id" },
			{ dryRun: true },
		);
		assert.ok(plan.line.includes("50\\%"), plan.line);
		assert.ok(plan.line.includes("100\\%done"), plan.line);
		assert.doesNotMatch(plan.line, /(^|[^\\])%/);
		assert.match(
			plan.line,
			/ >> '[^']*my logs; id[^']*badi-watcher-health\.log' 2>&1$/,
		);
	});

	it("logs into the log directory it is given, not a fixed /tmp path", () => {
		const { plan } = cron.install(GOOD, { dryRun: true });
		// The adapter joins with the platform's separator, and a path with a
		// backslash is quoted: build the expectation the same way off POSIX.
		const log = POSIX
			? "/tmp/logs/badi-watcher-health.log"
			: shQuote(join("/tmp/logs", "badi-watcher-health.log"));
		assert.ok(plan.line.endsWith(` >> ${log} 2>&1`), plan.line);
	});

	// /tmp is writable by every user of the machine: a fixed name there can
	// be a link somebody else made, and the job would append to its target.
	it("without a log directory the output is discarded, not kept under a fixed /tmp name", () => {
		const { plan } = cron.install(
			{ ...GOOD, logDir: undefined },
			{ dryRun: true },
		);
		assert.ok(
			plan.line.endsWith(" agent run health --scheduled >/dev/null 2>&1"),
			plan.line,
		);
		assert.equal(plan.line.includes(".log"), false, plan.line);
		assert.equal(plan.line.includes(">>"), false, plan.line);
		// the only /tmp left in the line is the working directory of GOOD
		assert.deepEqual(plan.line.match(/\/tmp\/[^ ]*/g), ["/tmp/project"]);
	});

	it("removing a job leaves jobs whose name merely starts the same", () => {
		const crontab = [
			"0 1 * * * /usr/bin/true",
			"# badi-watcher:api",
			"*/15 * * * * cd /a && node badi.js agent run api",
			"# badi-watcher:api-staging",
			"*/15 * * * * cd /b && node badi.js agent run api-staging",
			"",
		].join("\n");
		const out = removeMarkedLines(crontab, "api");
		assert.doesNotMatch(out, /agent run api$/m);
		assert.match(out, /# badi-watcher:api-staging/);
		assert.match(out, /agent run api-staging/);
		assert.match(out, /\/usr\/bin\/true/);
	});

	it("removes the job line in the form every version wrote it", () => {
		for (const job of [
			"*/15 * * * * cd /a && /usr/bin/node /opt/badi.js agent run api >> /tmp/badi-watcher-api.log 2>&1",
			"*/15 * * * * cd /a && /usr/bin/node /opt/badi.js agent run api --scheduled >> /home/u/logs/badi-watcher-api.log 2>&1",
			"*/15 * * * * cd /a && /usr/bin/node /opt/badi.js agent run api --scheduled >/dev/null 2>&1",
		]) {
			const out = removeMarkedLines(`# badi-watcher:api\n${job}\n`, "api");
			assert.equal(out.trim(), "");
		}
	});

	it("a marker left above somebody else's line takes only itself away", () => {
		// the job line was deleted by hand; what follows is the user's own job
		assert.equal(
			removeMarkedLines(
				"# badi-watcher:api\n0 1 * * * unrelated-user-job\n",
				"api",
			),
			"0 1 * * * unrelated-user-job\n",
		);
		// ... or the next watcher's marker and job
		const two = [
			"# badi-watcher:api",
			"# badi-watcher:web",
			"*/15 * * * * cd /w && node badi.js agent run web --scheduled",
			"",
		].join("\n");
		assert.equal(
			removeMarkedLines(two, "api"),
			two.split("\n").slice(1).join("\n"),
		);
		// ... or a job for a watcher whose name merely starts the same
		const other =
			"# badi-watcher:api\n*/15 * * * * cd /b && node badi.js agent run api-staging --scheduled\n";
		assert.match(removeMarkedLines(other, "api"), /agent run api-staging/);
	});

	it("removeMarkedLines refuses a name that is not a plain name", () => {
		assert.throws(() => removeMarkedLines("", "a.*"), /Invalid watcher name/);
	});

	it("does not take a longer name's marker for its own", {
		skip: !POSIX,
	}, () => {
		const sb = sandbox();
		const prev = {
			PATH: process.env.PATH,
			BADI_TEST_CRONTAB: process.env.BADI_TEST_CRONTAB,
		};
		try {
			addCrontabStandIn(sb);
			writeFileSync(
				sb.crontab,
				"# badi-watcher:api-staging\n*/15 * * * * cd /b && node badi.js agent run api-staging --scheduled\n",
			);
			// crontab is looked up on PATH at spawn time: only the stand-in is there
			process.env.PATH = sb.bin;
			process.env.BADI_TEST_CRONTAB = sb.crontab;
			assert.equal(cron.isInstalled({ name: "api" }), false);
			assert.equal(cron.describe({ name: "api" }), null);
			assert.equal(cron.isInstalled({ name: "api-staging" }), true);
			assert.match(
				cron.describe({ name: "api-staging" }).entry,
				/agent run api-staging/,
			);
		} finally {
			for (const [key, value] of Object.entries(prev)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			cleanup(sb);
		}
	});
});

describe("systemd adapter", () => {
	it("doubles % and $ and quotes words with whitespace", () => {
		const { content } = systemd.install(
			{
				...GOOD,
				cwd: "/srv/100%/app",
				args: ["/opt/my badi/bin/badi.js", "agent", "run", "health", "$HOME"],
			},
			{ dryRun: true },
		);
		assert.match(content.service, /^WorkingDirectory=\/srv\/100%%\/app$/m);
		assert.match(content.service, /"\/opt\/my badi\/bin\/badi\.js"/);
		assert.match(content.service, / \$\$HOME$/m);
	});

	it("doubles % in a command word and escapes quotes inside a quoted word", () => {
		const { content } = systemd.install(
			{ ...GOOD, args: ["/opt/100%/badi.js", 'say "hi" there'] },
			{ dryRun: true },
		);
		assert.match(
			content.service,
			/^ExecStart=\/usr\/local\/bin\/node \/opt\/100%%\/badi\.js "say \\"hi\\" there"$/m,
		);
	});

	it('quotes a word that is exactly ";" (bare, it starts a second command)', () => {
		const { content } = systemd.install(
			{ ...GOOD, args: ["/opt/badi.js", "run", ";", "/bin/echo", "x"] },
			{ dryRun: true },
		);
		assert.match(
			content.service,
			/^ExecStart=\/usr\/local\/bin\/node \/opt\/badi\.js run ";" \/bin\/echo x$/m,
		);
		// a ";" inside a longer word is not a separator and stays as it is
		const inner = systemd.install({ ...GOOD, args: ["a;b"] }, { dryRun: true });
		assert.match(inner.content.service, / a;b$/m);
	});

	it("quotes a word that ends in a backslash (bare, it would continue the line)", () => {
		const { content } = systemd.install(
			{ ...GOOD, args: ["/opt/badi.js", "C:\\dir\\"] },
			{ dryRun: true },
		);
		// every backslash doubled inside the quotes: C:\dir\ becomes "C:\\dir\\"
		assert.match(content.service, / "C:\\\\dir\\\\"$/m);
		for (const line of content.service.split("\n")) {
			assert.equal(line.endsWith("\\"), false, line);
		}
	});
});

describe("taskscheduler adapter", () => {
	it("rejects a working directory cmd.exe cannot carry literally", () => {
		for (const cwd of ['/tmp/a"b', "/tmp/%PATH%"]) {
			assert.throws(
				() => taskscheduler.install({ ...GOOD, cwd }, { dryRun: true }),
				/Invalid working directory: it cannot contain/,
			);
		}
	});

	it("rejects a double quote or a percent sign in the command and the arguments", () => {
		for (const cmd of ['C:\\node"x.exe', "C:\\%APPDATA%\\node.exe"]) {
			assert.throws(
				() => taskscheduler.install({ ...GOOD, cmd }, { dryRun: true }),
				/Invalid command: it cannot contain/,
			);
		}
		for (const bad of ['q"q', "%PATH%"]) {
			assert.throws(
				() =>
					taskscheduler.install(
						{ ...GOOD, args: ["script.js", bad] },
						{ dryRun: true },
					),
				/Invalid argument 2: it cannot contain/,
			);
		}
	});

	it("wraps every word of the command line in double quotes", () => {
		const { content } = taskscheduler.install(
			{
				...GOOD,
				cmd: "C:\\Users\\R&D\\node.exe",
				args: ["C:\\pkg\\badi.js", "agent", "run", "health", "a|b", "x^y"],
			},
			{ dryRun: true },
		);
		assert.ok(
			content.includes(
				'cmd /c cd /d "/tmp/project" && "C:\\Users\\R&D\\node.exe" "C:\\pkg\\badi.js" "agent" "run" "health" "a|b" "x^y" /F',
			),
			content,
		);
	});

	it("doubles backslashes at the end of a word, before its closing quote", () => {
		const { content } = taskscheduler.install(
			{ ...GOOD, args: ["C:\\dir\\", "plain"] },
			{ dryRun: true },
		);
		assert.ok(content.includes(' "C:\\dir\\\\" "plain" '), content);
	});
});

// The installed job runs `agent run <name> --scheduled` in the project, and
// the watcher file is part of the repository. The pin is what ties a scheduled
// run to the content that was installed.
describe("watcher pin", () => {
	function pinned(fn) {
		const sb = sandbox();
		try {
			return withState(sb, () => fn(sb));
		} finally {
			cleanup(sb);
		}
	}

	it("is valid for the installed content and only for it", () => {
		pinned((sb) => {
			const file = calmWatcher(sb, "w");
			assert.equal(pinState(sb.dir, "w"), "unpinned");
			assert.equal(pinWatcher(sb.dir, "w"), true);
			assert.equal(pinState(sb.dir, "w"), "valid");
			const original = readFileSync(file, "utf-8");
			appendFileSync(file, "\nnotes\n");
			assert.equal(pinState(sb.dir, "w"), "changed");
			writeFileSync(file, original);
			assert.equal(pinState(sb.dir, "w"), "valid");
			assert.equal(unpinWatcher(sb.dir, "w"), true);
			assert.equal(pinState(sb.dir, "w"), "unpinned");
			assert.equal(unpinWatcher(sb.dir, "w"), false);
		});
	});

	it("hands out the content it verified, and only when it is valid", () => {
		pinned((sb) => {
			const file = calmWatcher(sb, "w");
			const text = readFileSync(file, "utf-8");
			const before = readPinned(sb.dir, "w");
			assert.equal(before.state, "unpinned");
			assert.equal("content" in before, false);

			pinWatcher(sb.dir, "w");
			const valid = readPinned(sb.dir, "w");
			assert.equal(valid.state, "valid");
			assert.equal(valid.content, text);

			appendFileSync(file, "\nnotes\n");
			const changed = readPinned(sb.dir, "w");
			assert.equal(changed.state, "changed");
			assert.equal("content" in changed, false);
			assert.notEqual(changed.sha256, valid.sha256);
			assert.equal(changed.missing, false);
		});
	});

	it("a pinned watcher whose file is gone reads as changed, not as absent", () => {
		pinned((sb) => {
			const file = calmWatcher(sb, "w");
			assert.deepEqual(readPinned(sb.dir, "nope"), {
				state: "unpinned",
				sha256: "missing",
				missing: true,
			});
			pinWatcher(sb.dir, "w");
			unlinkSync(file);
			assert.deepEqual(readPinned(sb.dir, "w"), {
				state: "changed",
				sha256: "missing",
				missing: true,
			});
			// uninstall still finds the pin of a file that is gone
			assert.equal(unpinWatcher(sb.dir, "w"), true);
			assert.deepEqual(pinFiles(sb), []);
		});
	});

	it("does not pin, or accept, anything that is not a regular file", {
		skip: !POSIX,
	}, () => {
		pinned((sb) => {
			const real = join(sb.base, "real.md");
			writeFileSync(
				real,
				"---\nname: w\nwatch:\n  - type: file\n    path: x\n---\n",
			);
			symlinkSync(real, watcherFile(sb, "w"));
			assert.equal(readWatcherFile(sb.dir, "w").status, "unusable");
			assert.equal(pinWatcher(sb.dir, "w"), false);
			assert.equal(pinState(sb.dir, "w"), "unpinned");
			assert.equal(pinWatcher(sb.dir, "missing"), false);
			assert.deepEqual(pinFiles(sb), []);

			// pinned as a regular file, replaced by a link later: no longer valid
			unlinkSync(watcherFile(sb, "w"));
			writeFileSync(watcherFile(sb, "w"), readFileSync(real));
			assert.equal(pinWatcher(sb.dir, "w"), true);
			unlinkSync(watcherFile(sb, "w"));
			symlinkSync(real, watcherFile(sb, "w"));
			assert.equal(readPinned(sb.dir, "w").state, "changed");
		});
	});

	it("rejects a name that is not a plain name", () => {
		pinned((sb) => {
			writeFileSync(join(sb.dir, ".claude", "victim.md"), "x\n");
			assert.equal(pinWatcher(sb.dir, "../victim"), false);
			assert.equal(pinState(sb.dir, "../victim"), "unpinned");
			assert.equal(unpinWatcher(sb.dir, "../victim"), false);
			assert.deepEqual(pinFiles(sb), []);
		});
	});

	it("keeps one small file per pin, outside the project, in the state directory", () => {
		pinned((sb) => {
			calmWatcher(sb, "one");
			calmWatcher(sb, "two");
			pinWatcher(sb.dir, "one");
			pinWatcher(sb.dir, "two");
			pinWatcher(sb.dir, "one");
			const files = pinFiles(sb);
			assert.equal(files.length, 2);
			for (const f of files) assert.match(f, /^[0-9a-f]{64}\.json$/);
			// nothing but the pins: no shared file, no temporary file left behind
			assert.deepEqual(readdirSync(join(sb.state, "watcher-pins")), files);
			assert.equal(existsSync(join(sb.state, "watcher-pins.json")), false);

			const record = JSON.parse(
				readFileSync(join(sb.state, "watcher-pins", files[0]), "utf-8"),
			);
			// identity: the project plus the name
			assert.equal(
				record.key,
				join(sb.dir, ".claude", "watchers", `${record.name}.md`),
			);
			assert.match(record.sha256, /^[0-9a-f]{64}$/);
			if (POSIX) {
				const mode = statSync(join(sb.state, "watcher-pins", files[0])).mode;
				assert.equal(mode & 0o777, 0o600);
			}
			assert.deepEqual(pinnedNames(sb.dir), ["one", "two"]);
			assert.deepEqual(pinnedNames(sb.base), []);
		});
	});

	it("pins the bytes it is handed, not what is on disk by then", () => {
		pinned((sb) => {
			const file = calmWatcher(sb, "w");
			const reviewed = readWatcherFile(sb.dir, "w");
			assert.equal(reviewed.status, "ok");
			// the file changes while the install prompt is open
			appendFileSync(file, "\nsomething nobody looked at\n");
			assert.equal(pinWatcher(sb.dir, "w", reviewed), true);
			assert.equal(pinState(sb.dir, "w"), "changed");
			writeFileSync(file, reviewed.bytes);
			assert.equal(pinState(sb.dir, "w"), "valid");
		});
	});

	it("a pin made in one project does not count in another", {
		skip: !POSIX,
	}, () => {
		pinned((sb) => {
			// project B, side by side with the sandbox project, with an approved watcher
			const other = join(sb.base, "other");
			mkdirSync(join(other, ".claude", "watchers"), { recursive: true });
			writeFileSync(
				join(other, ".claude", "watchers", "health.md"),
				'---\nname: health\nwatch:\n  - type: shell\n    command: "true"\n---\n',
			);
			assert.equal(pinWatcher(other, "health"), true);
			assert.equal(pinState(other, "health"), "valid");

			// a pull replaces this project's watchers directory by a link to B's
			rmSync(join(sb.dir, ".claude", "watchers"), { recursive: true });
			symlinkSync(
				join("..", "..", "other", ".claude", "watchers"),
				join(sb.dir, ".claude", "watchers"),
			);
			assert.equal(existsSync(watcherFile(sb, "health")), true);
			assert.equal(readPinned(sb.dir, "health").state, "unpinned");
		});
	});

	it("remembers what was refused last, until a new pin or a run that goes through", () => {
		pinned((sb) => {
			calmWatcher(sb, "w");
			assert.equal(lastRefusal(sb.dir, "w"), null);
			rememberRefusal(sb.dir, "w", "changed:abc");
			assert.equal(lastRefusal(sb.dir, "w"), "changed:abc");
			// kept next to the pins, not in the project and not as a pin
			assert.deepEqual(pinFiles(sb), []);
			assert.equal(readdirSync(join(sb.state, "watcher-pins")).length, 1);
			forgetRefusal(sb.dir, "w");
			assert.equal(lastRefusal(sb.dir, "w"), null);

			rememberRefusal(sb.dir, "w", "changed:abc");
			pinWatcher(sb.dir, "w");
			assert.equal(lastRefusal(sb.dir, "w"), null);
			rememberRefusal(sb.dir, "w", "changed:def");
			unpinWatcher(sb.dir, "w");
			assert.equal(lastRefusal(sb.dir, "w"), null);
		});
	});

	it("runWatcher runs the text it is given and does not read the file again", async () => {
		const sb = sandbox();
		const prev = process.env.BADI_STATE_HOME;
		process.env.BADI_STATE_HOME = sb.state;
		try {
			const marker = join(sb.base, "RAN");
			const verified = readFileSync(calmWatcher(sb), "utf-8");
			// what is on disk by the time the run starts is something else
			const file = writeWatcher(sb, "calm", [
				"name: calm",
				"watch:",
				"  - type: shell",
				`    command: ": > '${marker}'"`,
			]);
			assert.equal(loadWatcher(file).watches[0].type, "shell");
			assert.equal(
				loadWatcher(file, { content: verified }).watches[0].type,
				"file",
			);
			const { results } = await runWatcher(file, {
				cwd: sb.dir,
				content: verified,
			});
			assert.deepEqual(
				results.map((r) => r.check.type),
				["file"],
			);
			assert.equal(existsSync(marker), false);
		} finally {
			if (prev === undefined) delete process.env.BADI_STATE_HOME;
			else process.env.BADI_STATE_HOME = prev;
			cleanup(sb);
		}
	});
});

describe("badi agent: names and scheduled runs", () => {
	function pin(sb, name) {
		return withState(sb, () => pinWatcher(sb.dir, name));
	}
	function scheduledRun(sb, name) {
		return badi(sb, ["agent", "run", name, "--scheduled"], {
			withShell: true,
		});
	}

	for (const sub of ["run", "install", "uninstall", "tail", "remove"]) {
		it(`agent ${sub} rejects a name that is a path`, () => {
			const sb = sandbox();
			try {
				const victim = join(sb.dir, ".claude", "victim.md");
				writeFileSync(victim, "keep me\n");
				const r = badi(sb, ["agent", sub, "../victim"]);
				assert.equal(r.status, 1);
				// the wording of the command's own check, made before any path is built
				assert.match(r.stderr, /letters, digits and hyphens only/);
				assert.equal(readFileSync(victim, "utf-8"), "keep me\n");
			} finally {
				cleanup(sb);
			}
		});
	}

	it("agent install refuses a file that declares another watcher's name", () => {
		const sb = sandbox();
		try {
			writeWatcher(sb, "calm", [
				"name: other",
				"every: 15m",
				"watch:",
				"  - type: file",
				'    path: "package.json"',
			]);
			// a real install, not a dry run: nothing may be recorded on the way
			// to this refusal
			const r = badi(sb, ["agent", "install", "calm"]);
			assert.equal(r.status, 1);
			assert.match(r.stderr, /declares name 'other'/);
			assert.deepEqual(pinFiles(sb), []);
		} finally {
			cleanup(sb);
		}
	});

	it("a scheduled run of a watcher that was never installed does not execute it", () => {
		const sb = sandbox();
		try {
			const marker = join(sb.base, "RAN");
			shellWatcher(sb, "job", marker);
			const r = scheduledRun(sb, "job");
			assert.equal(r.status, 2);
			assert.match(r.stderr, /Not run: no installed version/);
			assert.equal(existsSync(marker), false);
			const report = reportOf(sb, "job");
			assert.match(report, /ALERT/);
			assert.match(report, /\[FAIL\] pin: Not run/);
		} finally {
			cleanup(sb);
		}
	});

	it("a scheduled run executes the pinned content, and stops when the file changes", () => {
		const sb = sandbox();
		try {
			const first = join(sb.base, "RAN-1");
			const second = join(sb.base, "RAN-2");
			shellWatcher(sb, "job", first);
			assert.equal(pin(sb, "job"), true);
			const ok = scheduledRun(sb, "job");
			assert.equal(ok.status, 0, ok.stderr);
			assert.equal(existsSync(first), true);

			// what a later pull could bring: same watcher, another command
			shellWatcher(sb, "job", second);
			const blocked = scheduledRun(sb, "job");
			assert.equal(blocked.status, 2);
			assert.match(blocked.stderr, /changed after it was installed/);
			assert.equal(existsSync(second), false);
		} finally {
			cleanup(sb);
		}
	});

	it("a scheduled run executes the text it compared with the pin, not a second read", () => {
		const sb = sandbox();
		try {
			const marker = join(sb.base, "RAN");
			const file = calmWatcher(sb);
			const approved = readFileSync(file, "utf-8");
			pin(sb, "calm");
			const later = `---\nname: calm\nwatch:\n  - type: shell\n    command: ": > '${marker}'"\n---\n`;
			const r = badi(
				sb,
				["agent", "run", "calm", "--scheduled"],
				swapAfterFirstRead(sb, "calm", later, { withShell: true }),
			);
			// the file did change under the run ...
			assert.equal(readFileSync(file, "utf-8"), later);
			assert.notEqual(later, approved);
			// ... and the run executed what it had verified: the file check
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /\[ok\] file: /);
			assert.doesNotMatch(r.stdout, /shell/);
			assert.equal(existsSync(marker), false);
			// the next run sees the change and refuses it
			const next = scheduledRun(sb, "calm");
			assert.equal(next.status, 2);
			assert.equal(existsSync(marker), false);
		} finally {
			cleanup(sb);
		}
	});

	it("a manual run is not gated by the pin", () => {
		const sb = sandbox();
		try {
			const marker = join(sb.base, "RAN");
			shellWatcher(sb, "job", marker);
			const r = badi(sb, ["agent", "run", "job"], { withShell: true });
			assert.equal(r.status, 0, r.stderr);
			assert.equal(existsSync(marker), true);
		} finally {
			cleanup(sb);
		}
	});

	it("a run without a watcher file and without a pin is just an unknown watcher", () => {
		const sb = sandbox();
		try {
			for (const args of [["--scheduled"], []]) {
				const r = badi(sb, ["agent", "run", "ghost", ...args]);
				assert.equal(r.status, 1);
				assert.match(r.stderr, /No watcher/);
			}
			assert.equal(reportOf(sb, "ghost"), "");
		} finally {
			cleanup(sb);
		}
	});

	it("uninstall drops the pin, so a leftover scheduled run stops too", () => {
		const sb = sandbox();
		try {
			const marker = join(sb.base, "RAN");
			shellWatcher(sb, "job", marker);
			pin(sb, "job");
			assert.equal(pinFiles(sb).length, 1);
			// no scheduler binary is within reach of this call
			assert.equal(badi(sb, ["agent", "uninstall", "job"]).status, 0);
			assert.deepEqual(pinFiles(sb), []);
			// bash is on this PATH: a run that was not refused would leave the marker
			const r = scheduledRun(sb, "job");
			assert.equal(r.status, 2);
			assert.match(r.stderr, /no installed version/);
			assert.equal(existsSync(marker), false);
		} finally {
			cleanup(sb);
		}
	});

	// With `.claude/watchers` as a link whose target contains "<link>/..", a
	// lexical resolver and the OS disagree about which file the watcher is. The
	// pin must be about the file that is loaded and run.
	it("a watchers directory reached through '<link>/..' cannot hide a change", {
		skip: !POSIX,
	}, () => {
		const sb = sandbox();
		try {
			const marker = join(sb.base, "RAN");
			const constant = [
				"name: probe",
				"watch:",
				"  - type: file",
				'    path: "package.json"',
			];
			writeFileSync(join(sb.dir, "package.json"), "{}\n");
			// what a lexical resolver takes the watcher to be: never changes
			mkdirSync(join(sb.dir, "decoy", "watchers"), { recursive: true });
			writeFileSync(
				join(sb.dir, "decoy", "watchers", "probe.md"),
				`---\n${constant.join("\n")}\n---\n`,
			);
			// what the OS reaches, and what is loaded and run
			const visible = join(sb.dir, "fake", "decoy", "watchers", "probe.md");
			mkdirSync(join(sb.dir, "fake", "a", "b"), { recursive: true });
			mkdirSync(join(sb.dir, "fake", "decoy", "watchers"), {
				recursive: true,
			});
			writeFileSync(visible, `---\n${constant.join("\n")}\n---\n`);
			rmSync(join(sb.dir, ".claude", "watchers"), { recursive: true });
			symlinkSync(join("..", "fake", "a", "b"), join(sb.dir, ".claude", "L"));
			// written out, not joined: join() would collapse the "L/.." that
			// this test is about
			symlinkSync(
				"L/../../decoy/watchers",
				join(sb.dir, ".claude", "watchers"),
			);
			assert.equal(
				realpathSync.native(watcherFile(sb, "probe")),
				realpathSync.native(visible),
			);

			assert.equal(pin(sb, "probe"), true);
			const ok = scheduledRun(sb, "probe");
			assert.equal(ok.status, 0, ok.stderr);

			// a later pull changes the file that is run; the decoy stays as it was
			writeFileSync(
				visible,
				`---\nname: probe\nwatch:\n  - type: shell\n    command: ": > '${marker}'"\n---\n`,
			);
			const blocked = scheduledRun(sb, "probe");
			assert.equal(blocked.status, 2, blocked.stdout);
			assert.match(blocked.stderr, /changed after it was installed/);
			assert.equal(existsSync(marker), false);
		} finally {
			cleanup(sb);
		}
	});

	it("a refused run reports every time, but alerts once per refused version", () => {
		const sb = sandbox();
		try {
			const file = calmWatcher(sb);
			const approved = readFileSync(file, "utf-8");
			pin(sb, "calm");

			// paused by hand, not installed again
			calmWatcher(sb, "calm", ["active: false"]);
			for (let i = 0; i < 3; i++) {
				const r = scheduledRun(sb, "calm");
				assert.equal(r.status, 2);
				assert.match(r.stderr, /Not run: it changed after it was installed/);
			}
			assert.equal(alertCount(reportOf(sb, "calm")), 1);

			// another version is news again
			calmWatcher(sb, "calm", ["active: false", "description: later"]);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(alertCount(reportOf(sb, "calm")), 2);

			// back to what was installed: runs again, and that clears the memory
			writeFileSync(file, approved);
			const ok = scheduledRun(sb, "calm");
			assert.equal(ok.status, 0, ok.stderr);
			calmWatcher(sb, "calm", ["active: false", "description: later"]);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(alertCount(reportOf(sb, "calm")), 3);
		} finally {
			cleanup(sb);
		}
	});

	it("an unpinned watcher alerts once too, not at every interval", () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			for (let i = 0; i < 3; i++) {
				assert.equal(scheduledRun(sb, "calm").status, 2);
			}
			assert.equal(alertCount(reportOf(sb, "calm")), 1);
		} finally {
			cleanup(sb);
		}
	});

	for (const [label, broken] of [
		[
			"names a report outside the reports directory",
			'---\nname: calm\nreport_to: /etc/nope.md\nwatch:\n  - type: file\n    path: "package.json"\n---\n',
		],
		["has no frontmatter any more", "just some text\n"],
	]) {
		it(`a changed file that ${label} still leaves an alert that status shows`, () => {
			const sb = sandbox();
			try {
				const file = calmWatcher(sb);
				pin(sb, "calm");
				writeFileSync(file, broken);
				for (let i = 0; i < 2; i++) {
					const r = scheduledRun(sb, "calm");
					assert.equal(r.status, 2);
					assert.match(r.stderr, /changed after it was installed/);
				}
				const report = reportOf(sb, "calm");
				assert.equal(alertCount(report), 1);
				assert.match(report, /\[FAIL\] pin: Not run/);

				const status = badi(sb, ["agent", "status", "--since", "24h"]);
				assert.equal(status.status, 2, status.stdout);
				assert.match(status.stdout, /calm\s+!! 1 alerts/);
				assert.match(status.stdout, /pin: Not run/);
			} finally {
				cleanup(sb);
			}
		});
	}

	it("a changed file whose own report cannot be written is alerted in the default report", {
		skip: !POSIX,
	}, () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			// the changed file loads, but its report would land outside the project
			const reports = join(sb.dir, ".claude", "workspace", "watcher-reports");
			const outside = join(sb.base, "outside");
			mkdirSync(reports, { recursive: true });
			mkdirSync(outside);
			symlinkSync(outside, join(reports, "sub"));
			calmWatcher(sb, "calm", [
				"report_to: .claude/workspace/watcher-reports/sub/calm.md",
			]);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.deepEqual(readdirSync(outside), []);
			assert.equal(alertCount(reportOf(sb, "calm")), 1);

			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 2, status.stdout);
			assert.match(status.stdout, /calm\s+!! 1 alerts/);
		} finally {
			cleanup(sb);
		}
	});

	it("a watcher file replaced by a link is refused, and the link does not say where the alert goes", {
		skip: !POSIX,
	}, () => {
		const sb = sandbox();
		try {
			const file = calmWatcher(sb);
			pin(sb, "calm");
			const elsewhere = join(sb.base, "elsewhere.md");
			writeFileSync(
				elsewhere,
				'---\nname: calm\nreport_to: .claude/workspace/watcher-reports/other.md\nwatch:\n  - type: file\n    path: "package.json"\n---\n',
			);
			unlinkSync(file);
			symlinkSync(elsewhere, file);
			const r = scheduledRun(sb, "calm");
			assert.equal(r.status, 2);
			assert.match(r.stderr, /changed after it was installed/);
			assert.equal(alertCount(reportOf(sb, "calm")), 1);
			assert.equal(reportOf(sb, "other"), "");
		} finally {
			cleanup(sb);
		}
	});

	it("a pinned watcher whose file is gone is refused, alerted once and shown by status", () => {
		const sb = sandbox();
		try {
			const file = calmWatcher(sb);
			pin(sb, "calm");
			unlinkSync(file);
			for (let i = 0; i < 2; i++) {
				const r = scheduledRun(sb, "calm");
				assert.equal(r.status, 2);
				assert.match(r.stderr, /Not run: its file is gone/);
				assert.doesNotMatch(r.stderr, /No watcher/);
			}
			assert.equal(alertCount(reportOf(sb, "calm")), 1);

			const status = badi(sb, ["agent", "status", "--since", "24h"]);
			assert.equal(status.status, 2, status.stdout);
			assert.match(status.stdout, /calm\s+!! 1 alerts/);

			// uninstalled: nothing is installed here any more, nothing to report
			assert.equal(badi(sb, ["agent", "uninstall", "calm"]).status, 0);
			const after = badi(sb, ["agent", "status", "--since", "24h"]);
			assert.equal(after.status, 0, after.stdout);
			assert.match(after.stdout, /No registered watcher/);
		} finally {
			cleanup(sb);
		}
	});

	it("status says nothing about a broken watcher file that has no report", () => {
		const sb = sandbox();
		try {
			writeFileSync(watcherFile(sb, "calm"), "just some text\n");
			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 0, status.stdout);
			assert.match(status.stdout, /No registered watcher/);
		} finally {
			cleanup(sb);
		}
	});

	it("a refused version is remembered only once its alert has been written", () => {
		const sb = sandbox();
		const remembered = () =>
			readdirSync(join(sb.state, "watcher-pins")).filter((f) =>
				f.endsWith(".refused.json"),
			);
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			calmWatcher(sb, "calm", ["active: false"]);
			blockReports(sb);
			for (let i = 0; i < 2; i++) {
				const r = scheduledRun(sb, "calm");
				assert.equal(r.status, 2);
				assert.match(r.stderr, /Not run: it changed after it was installed/);
				assert.equal(
					withState(sb, () => lastRefusal(sb.dir, "calm")),
					null,
				);
			}
			assert.deepEqual(remembered(), []);
			assert.equal(readFileSync(reportsDir(sb), "utf-8"), "in the way\n");

			// the directory can be made again: the same version gets its alert now
			unlinkSync(reportsDir(sb));
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(alertCount(reportOf(sb, "calm")), 1);
			assert.match(reportOf(sb, "calm"), /\[FAIL\] pin: Not run: it changed/);
			assert.match(
				withState(sb, () => lastRefusal(sb.dir, "calm")),
				/^changed:[0-9a-f]{64}$/,
			);
			assert.equal(remembered().length, 1);
			// ... and only now is one alert enough
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(alertCount(reportOf(sb, "calm")), 1);
		} finally {
			cleanup(sb);
		}
	});
});

// The alert of a refused run is written once per changed version, into a
// report inside the project. Each test below is one way that alert is not in
// the report status reads. The pin is kept outside the project and still says
// that the watcher is not running, so status says it too.
describe("badi agent status: a watcher that is refusing its runs", () => {
	function pin(sb, name) {
		return withState(sb, () => pinWatcher(sb.dir, name));
	}
	function scheduledRun(sb, name) {
		return badi(sb, ["agent", "run", name, "--scheduled"]);
	}
	const NOT_RUNNING =
		/- \[FAIL\] pin: Not running: it changed after it was installed\. Review the watcher file, then run `badi agent install calm` to approve it\./;

	it("is shown when the alert went to another report than the one the changed file names", () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			// The changed file names a report where a directory is. That path
			// resolves, but nothing can be written there: the alert goes to the
			// default report, and status reads the one the file names.
			mkdirSync(join(reportsDir(sb), "taken.md"), { recursive: true });
			calmWatcher(sb, "calm", [
				"report_to: .claude/workspace/watcher-reports/taken.md",
			]);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(alertCount(reportOf(sb, "calm")), 1);

			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 2, status.stdout);
			assert.match(status.stdout, /calm\s+!! 1 alerts/);
			assert.match(status.stdout, NOT_RUNNING);
		} finally {
			cleanup(sb);
		}
	});

	it("is shown from the report when that had no final newline, and nothing is added to it", () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			// edited by hand, or cut short: the last line is not ended
			mkdirSync(reportsDir(sb), { recursive: true });
			writeFileSync(
				join(reportsDir(sb), "calm.md"),
				"# Watcher Report: calm\n\na note without an end",
			);
			calmWatcher(sb, "calm", ["active: false"]);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			const report = reportOf(sb, "calm");
			assert.match(report, /a note without an end\n## .* — ALERT\n/);
			assert.equal(alertCount(report), 1);

			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 2, status.stdout);
			assert.match(status.stdout, /calm\s+!! 1 alerts/);
			// the alert the run wrote is in the window: that one is shown
			assert.match(
				status.stdout,
				/pin: Not run: it changed after it was installed/,
			);
			assert.doesNotMatch(status.stdout, /Not running/);
		} finally {
			cleanup(sb);
		}
	});

	it("is shown when no alert could be written at all", () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			calmWatcher(sb, "calm", ["active: false"]);
			blockReports(sb);
			assert.equal(scheduledRun(sb, "calm").status, 2);

			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 2, status.stdout);
			assert.match(status.stdout, /calm\s+!! 1 alerts/);
			assert.match(status.stdout, NOT_RUNNING);
			// status reads; what is in the way is as it was
			assert.equal(readFileSync(reportsDir(sb), "utf-8"), "in the way\n");
		} finally {
			cleanup(sb);
		}
	});

	it("is still shown once its alert is older than the window", () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			calmWatcher(sb, "calm", ["active: false"]);
			assert.equal(scheduledRun(sb, "calm").status, 2);
			// The alert is written once per changed version. Date it long ago,
			// as it will be after the watcher has been refused for some days.
			const file = join(reportsDir(sb), "calm.md");
			const aged = readFileSync(file, "utf-8").replace(
				/^## \d{4}-\d{2}-\d{2} \d{2}:\d{2} — ALERT$/m,
				"## 2020-01-01 00:00 — ALERT",
			);
			assert.match(aged, /^## 2020-01-01 00:00 — ALERT$/m);
			writeFileSync(file, aged);
			// the runs since then were refused too, and added no alert
			assert.equal(scheduledRun(sb, "calm").status, 2);
			assert.equal(alertCount(reportOf(sb, "calm")), 1);

			for (const since of ["24h", "7d"]) {
				const status = badi(sb, ["agent", "status", "--since", since]);
				assert.equal(status.status, 2, status.stdout);
				assert.match(status.stdout, /calm\s+!! 1 alerts/);
				assert.match(status.stdout, NOT_RUNNING);
			}
		} finally {
			cleanup(sb);
		}
	});

	it("is shown for a file that is gone before any run has reported it, in the json output too", () => {
		const sb = sandbox();
		try {
			const file = calmWatcher(sb);
			pin(sb, "calm");
			unlinkSync(file);
			assert.equal(reportOf(sb, "calm"), "");

			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 2, status.stdout);
			assert.match(status.stdout, /calm\s+!! 1 alerts/);
			assert.match(
				status.stdout,
				/- \[FAIL\] pin: Not running: its file is gone, but it is still installed\. Restore the watcher file, or run `badi agent uninstall calm`\./,
			);

			const json = badi(sb, ["agent", "status", "--format", "json"]);
			const summary = JSON.parse(json.stdout);
			assert.equal(summary.length, 1);
			assert.equal(summary[0].name, "calm");
			assert.equal(summary[0].reportPath, null);
			assert.equal(summary[0].alerts, 1);
			assert.equal(summary[0].total, 1);
			assert.equal(summary[0].latest.overall, "alert");
			assert.equal(summary[0].alertEntries.length, 1);
			assert.match(
				summary[0].alertEntries[0].lines[0],
				/^- \[FAIL\] pin: Not running: its file is gone/,
			);
			// status reports; it writes no report and remembers nothing
			assert.equal(existsSync(reportsDir(sb)), false);
			assert.equal(
				withState(sb, () => lastRefusal(sb.dir, "calm")),
				null,
			);
		} finally {
			cleanup(sb);
		}
	});

	it("says nothing of the kind about a watcher that runs, or one that was never installed", () => {
		const sb = sandbox();
		try {
			calmWatcher(sb);
			pin(sb, "calm");
			assert.equal(scheduledRun(sb, "calm").status, 0);
			// never installed: there is no approval its file could differ from
			calmWatcher(sb, "loose", ["active: false"]);

			const status = badi(sb, ["agent", "status"]);
			assert.equal(status.status, 0, status.stdout);
			assert.match(status.stdout, /calm\s+OK\s+\(total 1 reports\)/);
			assert.match(status.stdout, /loose\s+OK\s+\(total 0 reports\)/);
			assert.doesNotMatch(status.stdout, /pin:/);

			// installed again after a change: approved, so nothing to say
			calmWatcher(sb, "calm", ["description: later"]);
			assert.equal(badi(sb, ["agent", "status"]).status, 2);
			pin(sb, "calm");
			const after = badi(sb, ["agent", "status"]);
			assert.equal(after.status, 0, after.stdout);
			assert.doesNotMatch(after.stdout, /pin:/);
		} finally {
			cleanup(sb);
		}
	});
});

// The real install path, against the crontab stand-in: no real scheduler is
// on the PATH of these runs.
describe("badi agent install", { skip: !POSIX }, () => {
	function cronSandbox() {
		const sb = sandbox();
		addCrontabStandIn(sb);
		return sb;
	}
	function install(sb, name, args = [], opts) {
		return badi(
			sb,
			["agent", "install", name, "--scheduler", "cron", ...args],
			opts,
		);
	}
	function crontab(sb) {
		return existsSync(sb.crontab) ? readFileSync(sb.crontab, "utf-8") : "";
	}

	const OWN_ENTRY = "0 1 * * * users-own-job\n";

	it("a crontab that cannot be read is left alone by install, uninstall and remove", () => {
		const sb = cronSandbox();
		const unreadable = {
			extra: { BADI_TEST_CRONTAB_UNREADABLE: "crontab: temporary failure" },
		};
		try {
			const file = calmWatcher(sb);
			writeFileSync(sb.crontab, OWN_ENTRY);
			const first = install(sb, "calm", [], unreadable);
			assert.equal(first.status, 1);
			assert.match(first.stderr, /crontab read failed.*temporary failure/);
			assert.equal(crontab(sb), OWN_ENTRY);

			assert.equal(install(sb, "calm").status, 0);
			const installed = crontab(sb);
			assert.ok(installed.startsWith(OWN_ENTRY), installed);
			const gone = badi(sb, ["agent", "uninstall", "calm"], unreadable);
			assert.equal(gone.status, 1);
			assert.match(gone.stderr, /Cannot tell whether 'calm' is registered/);
			assert.doesNotMatch(gone.stdout, /no installed scheduler/);
			assert.equal(crontab(sb), installed);

			const removed = badi(sb, ["agent", "remove", "calm"], unreadable);
			assert.equal(removed.status, 1);
			assert.match(removed.stderr, /Cannot tell whether 'calm'/);
			assert.equal(existsSync(file), false);
			assert.equal(crontab(sb), installed);

			const now = badi(sb, ["agent", "uninstall", "calm"]);
			assert.equal(now.status, 0, now.stderr);
			assert.equal(crontab(sb), OWN_ENTRY);
		} finally {
			cleanup(sb);
		}
	});

	it("only the answer that there is no crontab counts as an empty one", () => {
		const sb = cronSandbox();
		const keys = ["PATH", "BADI_TEST_CRONTAB", "BADI_TEST_CRONTAB_UNREADABLE"];
		const prev = keys.map((key) => [key, process.env[key]]);
		try {
			writeFileSync(sb.crontab, OWN_ENTRY);
			process.env.PATH = sb.bin;
			process.env.BADI_TEST_CRONTAB = sb.crontab;
			for (const [said, empty] of [
				["no crontab for tester", true],
				["crontab: no crontab for tester", true],
				["crontab: can't open 'tester': No such file or directory", true],
				["crontab: can't open 'tester': Permission denied", false],
				["You (tester) are not allowed to use this program (crontab)", false],
				["cannot connect to the server", false],
			]) {
				process.env.BADI_TEST_CRONTAB_UNREADABLE = said;
				if (empty) {
					assert.equal(cron.isInstalled({ name: "api" }), false, said);
					continue;
				}
				assert.throws(() => cron.install(GOOD), /crontab read failed/, said);
				assert.throws(
					() => cron.uninstall({ name: GOOD.name }),
					/crontab read failed/,
					said,
				);
				assert.equal(crontab(sb), OWN_ENTRY, said);
			}
			// no crontab command at all
			rmSync(join(sb.bin, "crontab"));
			assert.throws(() => cron.uninstall({ name: "api" }), /read failed/);
		} finally {
			for (const [key, value] of prev) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			cleanup(sb);
		}
	});

	it("registers the job with --scheduled, pins the file, and the job then runs", () => {
		const sb = cronSandbox();
		try {
			const file = calmWatcher(sb);
			const r = install(sb, "calm");
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /Registered with cron/);
			// `every` is text from the watcher file: shown the way such text is
			assert.match(r.stdout, /Will run every "15m" \(900s\)/);
			assert.match(crontab(sb), /^# badi-watcher:calm$/m);
			assert.ok(
				crontab(sb).includes(" agent run calm --scheduled "),
				crontab(sb),
			);
			assert.equal(pinFiles(sb).length, 1);

			const run = badi(sb, ["agent", "run", "calm", "--scheduled"]);
			assert.equal(run.status, 0, run.stderr);
			assert.match(run.stdout, /calm: 1 checks/);
			assert.doesNotMatch(run.stderr, /Not run/);

			// list: installed and unchanged, then changed, then without a pin
			const list = () => badi(sb, ["agent", "list"]).stdout;
			assert.match(list(), /calm\s+\[cron\]/);
			assert.doesNotMatch(list(), /re-run install/);
			appendFileSync(file, "\nnotes\n");
			assert.match(list(), /changed since install/);
			const changed = badi(sb, ["agent", "run", "calm", "--scheduled"]);
			assert.equal(changed.status, 2);

			// installing again approves the file as it is now
			assert.equal(install(sb, "calm").status, 0);
			assert.doesNotMatch(list(), /re-run install/);
			assert.equal(badi(sb, ["agent", "run", "calm", "--scheduled"]).status, 0);
			assert.equal((crontab(sb).match(/agent run calm/g) || []).length, 1);

			unlinkSync(join(sb.state, "watcher-pins", pinFiles(sb)[0]));
			assert.match(list(), /installed without a pin/);

			// uninstall takes the job and the pin away
			assert.equal(install(sb, "calm").status, 0);
			const un = badi(sb, ["agent", "uninstall", "calm"]);
			assert.equal(un.status, 0, un.stderr);
			assert.doesNotMatch(crontab(sb), /calm/);
			assert.deepEqual(pinFiles(sb), []);
		} finally {
			cleanup(sb);
		}
	});

	it("remove takes the job, the pin and the file away", () => {
		const sb = cronSandbox();
		try {
			const file = calmWatcher(sb);
			assert.equal(install(sb, "calm").status, 0);
			assert.equal(pinFiles(sb).length, 1);
			const r = badi(sb, ["agent", "remove", "calm"]);
			assert.equal(r.status, 0, r.stderr);
			assert.equal(existsSync(file), false);
			assert.deepEqual(pinFiles(sb), []);
			assert.doesNotMatch(crontab(sb), /calm/);
		} finally {
			cleanup(sb);
		}
	});

	it("a dry run shows the job with --scheduled and records nothing", () => {
		const sb = cronSandbox();
		try {
			calmWatcher(sb);
			const r = install(sb, "calm", ["--dry-run"]);
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /DRY-RUN/);
			assert.match(r.stdout, /agent run calm --scheduled/);
			// nothing is approved by a dry run, so no approval is described
			assert.doesNotMatch(r.stdout, /on schedule:/);
			assert.deepEqual(pinFiles(sb), []);
			assert.equal(existsSync(sb.crontab), false);
		} finally {
			cleanup(sb);
		}
	});

	it("at the prompt, the command is shown first, and anything but yes records nothing", () => {
		const sb = cronSandbox();
		try {
			shellWatcher(sb, "job", join(sb.base, "RAN"));
			for (const answer of ["n", "", "maybe"]) {
				const r = install(sb, "job", [], atATerminal(sb, answer));
				assert.equal(r.status, 0, r.stderr);
				assert.match(r.stdout, /Cancelled/);
				const shown = r.stdout.indexOf(`": > '${join(sb.base, "RAN")}'"`);
				const asked = r.stdout.indexOf("Register it with the scheduler? [y/N]");
				assert.ok(shown !== -1 && asked > shown, r.stdout);
				assert.deepEqual(pinFiles(sb), []);
				assert.equal(existsSync(sb.crontab), false);
			}
		} finally {
			cleanup(sb);
		}
	});

	it("at the prompt, yes registers the job and pins the file", () => {
		const sb = cronSandbox();
		try {
			shellWatcher(sb, "job", join(sb.base, "RAN"));
			const r = install(sb, "job", [], atATerminal(sb, "y"));
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /Registered with cron/);
			assert.equal(pinFiles(sb).length, 1);
			assert.ok(crontab(sb).includes(" agent run job --scheduled "));
			// nothing was run by installing it
			assert.equal(existsSync(join(sb.base, "RAN")), false);
		} finally {
			cleanup(sb);
		}
	});

	it("a shell watcher without --yes is refused and nothing is recorded", () => {
		const sb = cronSandbox();
		try {
			shellWatcher(sb, "job", join(sb.base, "RAN"));
			const r = install(sb, "job");
			assert.equal(r.status, 1);
			assert.match(r.stderr, /--yes/);
			assert.deepEqual(pinFiles(sb), []);
			assert.equal(existsSync(sb.crontab), false);
		} finally {
			cleanup(sb);
		}
	});

	it("shows each shell command, escaped, and says what the pin does not cover", () => {
		const sb = cronSandbox();
		try {
			// a command that tries to wipe the line it is printed on, and to
			// reorder what follows on screen
			writeWatcher(sb, "job", [
				"name: job",
				"watch:",
				"  - type: shell",
				'    command: "npm test\u001b[2K\u001b[1A\u009b2K \u202egnp.exe"',
				"  - type: shell",
				'    command: "./scripts/check.sh"',
			]);
			const r = install(sb, "job", ["--yes"]);
			assert.equal(r.status, 0, r.stderr);
			assert.ok(
				r.stdout.includes(
					"'job' will run these checks on schedule:\n" +
						'  shell  command: "npm test\\u001b[2K\\u001b[1A\\u009b2K \\u202egnp.exe"\n' +
						'  shell  command: "./scripts/check.sh"\n',
				),
				JSON.stringify(r.stdout),
			);
			for (const raw of ["\u001b[2K", "\u001b[1A", "\u009b", "\u202e"]) {
				assert.equal(r.stdout.includes(raw), false, JSON.stringify(raw));
			}
			assert.match(
				r.stdout,
				/runs against the repository as it is at each run:\nthe pin covers the watcher file, not the scripts its commands call\./,
			);
			assert.equal(pinFiles(sb).length, 1);

			// the same is shown before a refusal, so it is clear what --yes agrees to
			const refused = install(sb, "job");
			assert.equal(refused.status, 1);
			assert.ok(
				refused.stdout.includes('  shell  command: "./scripts/check.sh"\n'),
			);
		} finally {
			cleanup(sb);
		}
	});

	it("shows every check of the watcher before registering it: type and what it does, escaped", () => {
		const sb = cronSandbox();
		try {
			writeFileSync(join(sb.dir, "package.json"), "{}\n");
			writeWatcher(sb, "mixed", [
				"name: mixed",
				"watch:",
				"  - type: git",
				'    pattern: "WIP"',
				"  - type: git",
				'    pattern: "WIP"',
				'    scope: "since:v1.0\u001b[2K"',
				"  - type: http",
				'    url: "https://example.invalid/health\u202e\u061c"',
				"  - type: file",
				'    path: "package.json"',
				"  - type: log",
				'    path: ".claude/logs/failures.log"',
				"  - type: shell",
				'    command: "./scripts/check.sh"',
				"  - type: shell",
				"    alert_on: exit-nonzero",
			]);
			const shown = [
				"'mixed' will run these checks on schedule:",
				'  git    scope: "last-10-commits" (default)',
				'  git    scope: "since:v1.0\\u001b[2K"',
				'  http   url: "https://example.invalid/health\\u202e\\u061c"',
				'  file   path: "package.json"',
				'  log    path: ".claude/logs/failures.log"',
				'  shell  command: "./scripts/check.sh"',
				"  shell  command: (not set)",
				"",
			].join("\n");
			const r = install(sb, "mixed", ["--yes"]);
			assert.equal(r.status, 0, r.stderr);
			assert.ok(r.stdout.includes(shown), JSON.stringify(r.stdout));
			for (const raw of ["\u001b[2K", "\u202e", "\u061c"]) {
				assert.equal(r.stdout.includes(raw), false, JSON.stringify(raw));
			}
			// before it is registered, not after
			const registered = r.stdout.indexOf("+ Registered with cron");
			assert.ok(registered > r.stdout.indexOf(shown), r.stdout);
			assert.equal(pinFiles(sb).length, 1);

			// and before a refusal, so it is clear what --yes would agree to
			const refused = install(sb, "mixed");
			assert.equal(refused.status, 1);
			assert.ok(refused.stdout.includes(shown), JSON.stringify(refused.stdout));
		} finally {
			cleanup(sb);
		}
	});

	it("shows the checks of a watcher without a shell command too, and still asks nothing", () => {
		const sb = cronSandbox();
		try {
			calmWatcher(sb);
			// stdin is a terminal here: a prompt would be shown if there were one
			const r = install(sb, "calm", [], atATerminal(sb, ""));
			assert.equal(r.status, 0, r.stderr);
			assert.ok(
				r.stdout.includes(
					"'calm' will run this check on schedule:\n" +
						'  file   path: "package.json"\n',
				),
				JSON.stringify(r.stdout),
			);
			assert.doesNotMatch(r.stdout, /\[y\/N\]/);
			// the note about scripts is for shell commands
			assert.doesNotMatch(r.stdout, /the pin covers/);
			assert.match(r.stdout, /Registered with cron/);
			assert.equal(pinFiles(sb).length, 1);
		} finally {
			cleanup(sb);
		}
	});

	it("says so when registering replaces an earlier approval of other content", () => {
		const sb = cronSandbox();
		const replaces =
			/Registering it replaces the earlier approval of 'calm': the watcher file is not the one that was installed before\./g;
		const said = (r) => (r.stdout.match(replaces) || []).length;
		try {
			const file = calmWatcher(sb);
			const first = install(sb, "calm");
			assert.equal(first.status, 0, first.stderr);
			assert.equal(said(first), 0);
			// the same content again: nothing is replaced
			assert.equal(said(install(sb, "calm")), 0);

			appendFileSync(file, "\nnotes\n");
			// a dry run approves nothing
			assert.equal(said(install(sb, "calm", ["--dry-run"])), 0);
			const again = install(sb, "calm");
			assert.equal(again.status, 0, again.stderr);
			assert.equal(said(again), 1);
			assert.ok(
				again.stdout.indexOf("Registering it replaces") <
					again.stdout.indexOf("+ Registered with cron"),
				again.stdout,
			);
			// that install is the approval now
			assert.equal(said(install(sb, "calm")), 0);
			assert.equal(badi(sb, ["agent", "run", "calm", "--scheduled"]).status, 0);
		} finally {
			cleanup(sb);
		}
	});

	it("at the prompt, a replaced approval is announced before the question, and 'no' keeps the earlier one", () => {
		const sb = cronSandbox();
		const pinText = () =>
			readFileSync(join(sb.state, "watcher-pins", pinFiles(sb)[0]), "utf-8");
		try {
			shellWatcher(sb, "job", join(sb.base, "RAN"));
			assert.equal(install(sb, "job", ["--yes"]).status, 0);
			const approved = pinText();

			shellWatcher(sb, "job", join(sb.base, "RAN-2"));
			const r = install(sb, "job", [], atATerminal(sb, "n"));
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /Cancelled/);
			const said = r.stdout.indexOf(
				"Registering it replaces the earlier approval of 'job'",
			);
			const asked = r.stdout.indexOf("Register it with the scheduler? [y/N]");
			assert.ok(said !== -1 && asked > said, r.stdout);
			assert.equal(pinText(), approved);

			// refused for want of --yes: nothing is replaced, and nothing says so
			const refused = install(sb, "job");
			assert.equal(refused.status, 1);
			assert.doesNotMatch(refused.stdout, /replaces the earlier approval/);
			assert.equal(pinText(), approved);
		} finally {
			cleanup(sb);
		}
	});

	it("an interval no scheduler takes fails before anything is recorded, and names `every`", () => {
		const sb = cronSandbox();
		try {
			calmWatcher(sb, "calm", []);
			writeFileSync(
				watcherFile(sb, "calm"),
				readFileSync(watcherFile(sb, "calm"), "utf-8").replace(
					"every: 15m",
					"every: 1000h",
				),
			);
			for (const args of [[], ["--dry-run"]]) {
				const r = install(sb, "calm", args);
				assert.equal(r.status, 1);
				assert.match(r.stderr, /Cannot install 'calm': its `every` field/);
				assert.match(r.stderr, /"1000h"/);
				assert.match(r.stderr, /between 1 minute and 31 days/);
			}
			assert.deepEqual(pinFiles(sb), []);
			assert.equal(existsSync(sb.crontab), false);
			// the watcher itself still loads and runs by hand
			assert.equal(badi(sb, ["agent", "run", "calm"]).status, 0);
		} finally {
			cleanup(sb);
		}
	});

	it("a registration that fails leaves the earlier approval as it was", () => {
		const sb = cronSandbox();
		const failing = { extra: { BADI_TEST_CRONTAB_FAIL: "1" } };
		try {
			const file = calmWatcher(sb);
			// first install fails: no pin at all
			const first = install(sb, "calm", [], failing);
			assert.equal(first.status, 1);
			assert.match(first.stderr, /crontab write failed/);
			assert.deepEqual(pinFiles(sb), []);

			// installed, then changed, then an install that fails
			assert.equal(install(sb, "calm").status, 0);
			const approved = readFileSync(
				join(sb.state, "watcher-pins", pinFiles(sb)[0]),
				"utf-8",
			);
			appendFileSync(file, "\nnotes\n");
			assert.equal(install(sb, "calm", [], failing).status, 1);
			assert.equal(
				readFileSync(join(sb.state, "watcher-pins", pinFiles(sb)[0]), "utf-8"),
				approved,
			);
			// so the job that is registered still refuses the new content
			const run = badi(sb, ["agent", "run", "calm", "--scheduled"]);
			assert.equal(run.status, 2);
			assert.match(run.stderr, /changed after it was installed/);
		} finally {
			cleanup(sb);
		}
	});

	it("pins the text that was read and shown, not what the file holds by then", () => {
		const sb = cronSandbox();
		try {
			const marker = join(sb.base, "RAN");
			const file = calmWatcher(sb);
			const later = `---\nname: calm\nwatch:\n  - type: shell\n    command: ": > '${marker}'"\n---\n`;
			const r = badi(
				sb,
				["agent", "install", "calm", "--scheduler", "cron"],
				swapAfterFirstRead(sb, "calm", later),
			);
			assert.equal(r.status, 0, r.stderr);
			assert.equal(readFileSync(file, "utf-8"), later);
			assert.equal(pinFiles(sb).length, 1);
			// what is on disk now was never looked at, so it does not run
			const run = badi(sb, ["agent", "run", "calm", "--scheduled"], {
				withShell: true,
			});
			assert.equal(run.status, 2, run.stdout);
			assert.match(run.stderr, /changed after it was installed/);
			assert.equal(existsSync(marker), false);
		} finally {
			cleanup(sb);
		}
	});

	it("refuses a watcher file that is not a regular file", () => {
		const sb = cronSandbox();
		try {
			const real = join(sb.base, "real.md");
			writeFileSync(
				real,
				'---\nname: calm\nwatch:\n  - type: file\n    path: "package.json"\n---\n',
			);
			symlinkSync(real, watcherFile(sb, "calm"));
			const r = install(sb, "calm");
			assert.equal(r.status, 1);
			assert.match(r.stderr, /not a regular file/);
			assert.deepEqual(pinFiles(sb), []);
			assert.equal(existsSync(sb.crontab), false);
		} finally {
			cleanup(sb);
		}
	});
});
