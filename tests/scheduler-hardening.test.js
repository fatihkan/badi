// The scheduler adapters write a job into the user's crontab / LaunchAgents /
// systemd units / Task Scheduler. These tests cover what is allowed into such
// a job, and what a scheduled run is allowed to execute afterwards.
//
// Nothing here registers a real job: adapters are only called with dryRun (or
// with input they must reject before doing anything), and CLI runs use
// `agent run`, never a real `agent install`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
	isValidJobName,
	shQuote,
} from "../lib/schedulers/validate.js";
import { pinState, pinWatcher, unpinWatcher } from "../lib/watchers/pin.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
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
			"a NUL in the working directory",
			{ cwd: "/tmp/a\0b" },
			/control characters/,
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

	it("shQuote leaves plain words bare and neutralizes everything else", () => {
		assert.equal(shQuote("/usr/bin/node"), "/usr/bin/node");
		assert.equal(shQuote("my project"), "'my project'");
		assert.equal(shQuote("a;id"), "'a;id'");
		assert.equal(shQuote("$(id)"), "'$(id)'");
		assert.equal(shQuote("it's"), "'it'\\''s'");
		// what a shell makes of the quoted form is the original word again
		if (process.platform !== "win32") {
			for (const word of [
				"my project",
				"a;id",
				"$(id)",
				"it's",
				"`id`",
				'say "hi"',
			]) {
				const r = spawnSync("sh", ["-c", `printf %s ${shQuote(word)}`], {
					encoding: "utf-8",
				});
				assert.equal(r.stdout, word);
			}
		}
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

	it("logs into the log directory it is given, not a fixed /tmp path", () => {
		const { plan } = cron.install(GOOD, { dryRun: true });
		assert.ok(
			plan.line.includes(">> /tmp/logs/badi-watcher-health.log 2>&1"),
			plan.line,
		);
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
});

describe("taskscheduler adapter", () => {
	it("rejects a working directory cmd.exe cannot carry literally", () => {
		for (const cwd of ['C:\\a"b', "/tmp/%PATH%"]) {
			assert.throws(
				() => taskscheduler.install({ ...GOOD, cwd }, { dryRun: true }),
				/working directory/,
			);
		}
	});
});

// The installed job re-reads the watcher file on every run, and that file is
// part of the repository. The pin is what ties a scheduled run to the content
// that was installed.
describe("watcher pin", () => {
	function withState(fn) {
		const dir = mkdtempSync(join(tmpdir(), "badi-pin-"));
		const prev = process.env.BADI_STATE_HOME;
		process.env.BADI_STATE_HOME = join(dir, "state");
		try {
			return fn(dir);
		} finally {
			if (prev === undefined) delete process.env.BADI_STATE_HOME;
			else process.env.BADI_STATE_HOME = prev;
			rmSync(dir, { recursive: true, force: true });
		}
	}

	it("is valid for the installed content and only for it", () => {
		withState((dir) => {
			const file = join(dir, "w.md");
			writeFileSync(file, "one\n");
			assert.equal(pinState(file), "unpinned");
			assert.equal(pinWatcher(file), true);
			assert.equal(pinState(file), "valid");
			appendFileSync(file, "two\n");
			assert.equal(pinState(file), "changed");
			writeFileSync(file, "one\n");
			assert.equal(pinState(file), "valid");
			assert.equal(unpinWatcher(file), true);
			assert.equal(pinState(file), "unpinned");
		});
	});

	it("does not pin, or accept, anything that is not a regular file", {
		skip: process.platform === "win32",
	}, () => {
		withState((dir) => {
			const real = join(dir, "real.md");
			const link = join(dir, "link.md");
			writeFileSync(real, "one\n");
			symlinkSync(real, link);
			assert.equal(pinWatcher(link), false);
			assert.equal(pinState(link), "unpinned");
			assert.equal(pinWatcher(join(dir, "missing.md")), false);
		});
	});

	it("keeps pins outside the project, in the state directory", () => {
		withState((dir) => {
			const file = join(dir, "w.md");
			writeFileSync(file, "one\n");
			pinWatcher(file);
			assert.ok(existsSync(join(dir, "state", "watcher-pins.json")));
		});
	});
});

describe("badi agent: names and scheduled runs", () => {
	function project() {
		const dir = mkdtempSync(join(tmpdir(), "badi-agent-hard-"));
		mkdirSync(join(dir, ".claude", "watchers"), { recursive: true });
		spawnSync("git", ["init", "-q"], { cwd: dir });
		return dir;
	}
	function env(dir) {
		return {
			...process.env,
			BADI_STATE_HOME: join(dir, "state"),
			XDG_CONFIG_HOME: join(dir, "xdg"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
		};
	}
	function badi(dir, args) {
		return spawnSync(process.execPath, [CLI, ...args], {
			cwd: dir,
			encoding: "utf-8",
			timeout: 30000,
			env: env(dir),
		});
	}
	function shellWatcher(dir, name, marker) {
		const file = join(dir, ".claude", "watchers", `${name}.md`);
		writeFileSync(
			file,
			`---\nname: ${name}\nevery: 15m\nwatch:\n  - type: shell\n    command: "touch ${marker}"\n---\n`,
		);
		return file;
	}
	// pin from this process, into the state directory the CLI run will read
	function pin(dir, file) {
		const prev = process.env.BADI_STATE_HOME;
		process.env.BADI_STATE_HOME = join(dir, "state");
		try {
			return pinWatcher(file);
		} finally {
			if (prev === undefined) delete process.env.BADI_STATE_HOME;
			else process.env.BADI_STATE_HOME = prev;
		}
	}

	for (const sub of ["run", "install", "uninstall", "tail", "remove"]) {
		it(`agent ${sub} rejects a name that is a path`, () => {
			const dir = project();
			try {
				const victim = join(dir, ".claude", "victim.md");
				writeFileSync(victim, "keep me\n");
				const r = badi(dir, ["agent", sub, "../victim"]);
				assert.equal(r.status, 1);
				assert.match(r.stderr, /Invalid watcher name/);
				assert.equal(readFileSync(victim, "utf-8"), "keep me\n");
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		});
	}

	it("agent install refuses a file that declares another watcher's name", () => {
		const dir = project();
		try {
			writeFileSync(
				join(dir, ".claude", "watchers", "calm.md"),
				'---\nname: other\nevery: 15m\nwatch:\n  - type: git\n    pattern: "x"\n---\n',
			);
			const r = badi(dir, ["agent", "install", "calm", "--dry-run"]);
			assert.equal(r.status, 1);
			assert.match(r.stderr, /declares name 'other'/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a scheduled run of a watcher that was never installed does not execute it", () => {
		const dir = project();
		try {
			const marker = join(dir, "RAN");
			shellWatcher(dir, "job", marker);
			const r = badi(dir, ["agent", "run", "job", "--scheduled"]);
			assert.equal(r.status, 2);
			assert.match(r.stderr, /Not run/);
			assert.equal(existsSync(marker), false);
			const report = readFileSync(
				join(dir, ".claude", "workspace", "watcher-reports", "job.md"),
				"utf-8",
			);
			assert.match(report, /ALERT/);
			assert.match(report, /\[FAIL\] pin: Not run/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a scheduled run executes the pinned content, and stops when the file changes", () => {
		const dir = project();
		try {
			const first = join(dir, "RAN-1");
			const second = join(dir, "RAN-2");
			const file = shellWatcher(dir, "job", first);
			assert.equal(pin(dir, file), true);
			const ok = badi(dir, ["agent", "run", "job", "--scheduled"]);
			assert.equal(ok.status, 0, ok.stderr);
			assert.equal(existsSync(first), true);

			// what a later pull could bring: same watcher, another command
			shellWatcher(dir, "job", second);
			const blocked = badi(dir, ["agent", "run", "job", "--scheduled"]);
			assert.equal(blocked.status, 2);
			assert.match(blocked.stderr, /changed after it was installed/);
			assert.equal(existsSync(second), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a manual run is not gated by the pin", () => {
		const dir = project();
		try {
			const marker = join(dir, "RAN");
			shellWatcher(dir, "job", marker);
			const r = badi(dir, ["agent", "run", "job"]);
			assert.equal(r.status, 0, r.stderr);
			assert.equal(existsSync(marker), true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("uninstall drops the pin, so a leftover scheduled run stops too", () => {
		const dir = project();
		try {
			const marker = join(dir, "RAN");
			const file = shellWatcher(dir, "job", marker);
			pin(dir, file);
			assert.equal(badi(dir, ["agent", "uninstall", "job"]).status, 0);
			const r = badi(dir, ["agent", "run", "job", "--scheduled"]);
			assert.equal(r.status, 2);
			assert.equal(existsSync(marker), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("the job that install registers carries --scheduled", () => {
		const dir = project();
		try {
			writeFileSync(
				join(dir, ".claude", "watchers", "calm.md"),
				'---\nname: calm\nevery: 15m\nwatch:\n  - type: git\n    pattern: "x"\n---\n',
			);
			const r = badi(dir, ["agent", "install", "calm", "--dry-run"]);
			assert.equal(r.status, 0, r.stderr);
			assert.match(r.stdout, /--scheduled/);
			// a dry run pins nothing
			assert.equal(existsSync(join(dir, "state", "watcher-pins.json")), false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
