// A registration that failed must be an error. launchd, systemd and Task
// Scheduler used to ignore the result, so a watcher that never ran was reported
// as registered. The tool is always a stand-in passed in as `run`: nothing here
// starts launchctl, systemctl or schtasks.

import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import launchd from "../lib/schedulers/launchd.js";
import systemd from "../lib/schedulers/systemd.js";
import taskscheduler from "../lib/schedulers/taskscheduler.js";

const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let home;
let calls;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "badi-reg-"));
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	assert.equal(homedir(), home); // the adapters write below it
	calls = [];
});
afterEach(() => {
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(home, { recursive: true, force: true });
});

const job = () => ({
	name: "health",
	cmd: "/usr/bin/node",
	args: ["badi.js", "agent", "run", "health"],
	cwd: "/tmp",
	intervalSeconds: 900,
	logDir: join(home, "logs"),
});

/** `answer(args)` gives the exit status, or a whole result. */
const runner = (answer) => (cmd, args) => {
	calls.push([cmd, ...args].join(" "));
	const r = answer(args);
	return typeof r === "number" ? { status: r, stderr: r ? "no luck" : "" } : r;
};
const ok = runner(() => 0);
const sleep = () => {};

const files = {
	launchd: ["Library/LaunchAgents/com.badi.watcher.health.plist"],
	systemd: [
		".config/systemd/user/badi-watcher-health.service",
		".config/systemd/user/badi-watcher-health.timer",
	],
};

for (const [adapter, verb] of [
	[launchd, process.getuid ? "bootstrap" : "load"],
	[systemd, "enable"],
]) {
	describe(`${adapter.id}: registration`, () => {
		const paths = () => files[adapter.id].map((p) => join(home, p));

		it("succeeds when the tool does", () => {
			adapter.install(job(), { run: ok, sleep });
			assert.ok(calls.some((c) => c.includes(` ${verb}`)));
			for (const p of paths()) assert.ok(existsSync(p));
		});

		it("throws with the tool's message and leaves no job file", () => {
			const run = runner((args) => (args.includes(verb) ? 5 : 0));
			assert.throws(
				() => adapter.install(job(), { run, sleep }),
				new RegExp(`${verb} failed \\(exit 5: no luck\\)`),
			);
			for (const p of paths()) assert.equal(existsSync(p), false);
		});

		it("throws when the tool cannot be started", () => {
			const run = runner(() => ({ status: null, error: new Error("ENOENT") }));
			assert.throws(() => adapter.install(job(), { run, sleep }), /ENOENT/);
		});

		it("puts the files of an earlier registration back", () => {
			for (const p of paths()) {
				mkdirSync(join(p, ".."), { recursive: true });
				writeFileSync(p, "earlier");
			}
			const run = runner((args) => (args.includes(verb) ? 5 : 0));
			assert.throws(() => adapter.install(job(), { run, sleep }));
			for (const p of paths())
				assert.equal(readFileSync(p, "utf-8"), "earlier");
		});
	});
}

describe("launchd: replacing a loaded job", { skip: !process.getuid }, () => {
	it("waits for launchd to let go of the old one", () => {
		let refusals = 3;
		const run = runner((args) =>
			args[0] === "bootstrap" && refusals-- > 0 ? 5 : 0,
		);
		launchd.install(job(), { run, sleep });
		assert.equal(calls.filter((c) => c.includes("bootstrap")).length, 4);
	});

	it("a failure says that the earlier job is unloaded, and what loads it", () => {
		const plist = join(home, files.launchd[0]);
		mkdirSync(join(plist, ".."), { recursive: true });
		writeFileSync(plist, "earlier");
		const run = runner((args) => (args[0] === "bootstrap" ? 5 : 0));
		assert.throws(
			() => launchd.install(job(), { run, sleep }),
			(e) => {
				assert.match(e.message, /bootstrap failed \(exit 5: no luck\)/);
				assert.match(e.message, /was unloaded and does not run now/);
				assert.match(e.message, /badi agent install health$/);
				return true;
			},
		);
		assert.equal(readFileSync(plist, "utf-8"), "earlier");
	});

	it("does not retry when no job was loaded", () => {
		const run = runner(() => 5);
		assert.throws(
			() => launchd.install(job(), { run, sleep }),
			(e) => !e.message.includes("unloaded"),
		);
		assert.equal(calls.filter((c) => c.includes("bootstrap")).length, 1);
	});
});

describe("taskscheduler: registration", () => {
	it("throws when schtasks refuses", () => {
		taskscheduler.install(job(), { run: ok });
		assert.match(calls[0], /^schtasks \/Create /);
		assert.throws(
			() => taskscheduler.install(job(), { run: runner(() => 1) }),
			/schtasks \/Create failed \(exit 1: no luck\)/,
		);
		assert.deepEqual(readdirSync(home), []);
	});
});
