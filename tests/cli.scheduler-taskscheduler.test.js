// Windows Task Scheduler backend tests.
// Adapter shape (id/platform/isAvailable/install/uninstall) is verified on all
// platforms. Real schtasks invocation is smoke-tested only on Windows + CI matrix.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isWindows } from "../lib/platform.js";
import taskscheduler from "../lib/schedulers/taskscheduler.js";

describe("taskscheduler adapter shape", () => {
	it("id and platform defined", () => {
		assert.equal(taskscheduler.id, "taskscheduler");
		assert.equal(taskscheduler.platform, "win32");
	});

	it("API methods present", () => {
		for (const fn of [
			"isAvailable",
			"install",
			"uninstall",
			"isInstalled",
			"describe",
		]) {
			assert.equal(
				typeof taskscheduler[fn],
				"function",
				`${fn} should be a function`,
			);
		}
	});
});

describe("taskscheduler.isAvailable", () => {
	it("non-Windows'ta false", () => {
		if (!isWindows) {
			assert.equal(taskscheduler.isAvailable(), false);
		}
	});

	it("returns a boolean on Windows", () => {
		if (isWindows) {
			assert.equal(typeof taskscheduler.isAvailable(), "boolean");
		}
	});
});

describe("taskscheduler.install dryRun", () => {
	it("dryRun returns task name + plan (cross-platform)", () => {
		const r = taskscheduler.install(
			{
				name: "test-task",
				cmd: "node",
				args: ["script.js"],
				cwd: "/tmp",
				intervalSeconds: 3600,
			},
			{ dryRun: true },
		);
		assert.match(r.plan, /Badi\\test-task/);
		assert.match(r.content, /schtasks/);
		assert.match(r.content, /HOURLY/);
	});

	it("intervalSeconds 86400 -> DAILY", () => {
		const r = taskscheduler.install(
			{
				name: "daily-task",
				cmd: "node",
				args: [],
				cwd: "/tmp",
				intervalSeconds: 86400,
			},
			{ dryRun: true },
		);
		assert.match(r.content, /DAILY/);
	});

	it("intervalSeconds 300 -> MINUTE 5", () => {
		const r = taskscheduler.install(
			{
				name: "freq",
				cmd: "node",
				args: [],
				cwd: "/tmp",
				intervalSeconds: 300,
			},
			{ dryRun: true },
		);
		assert.match(r.content, /MINUTE/);
		assert.match(r.content, /\/MO 5/);
	});
});

describe("taskscheduler.uninstall dryRun", () => {
	it("dryRun returns the existed flag", () => {
		// Even a dry run asks schtasks whether the task exists. With a PATH
		// that holds no program, the developer's own task list is not queried.
		const empty = mkdtempSync(join(tmpdir(), "badi-tasks-"));
		const prev = process.env.PATH;
		process.env.PATH = empty;
		try {
			const r = taskscheduler.uninstall({ name: "x" }, { dryRun: true });
			assert.equal(r.existed, false);
			assert.match(r.plan, /Badi\\x/);
		} finally {
			process.env.PATH = prev;
			rmSync(empty, { recursive: true, force: true });
		}
	});
});

describe("taskscheduler in registry", () => {
	it("present in the SCHEDULERS list", async () => {
		const { SCHEDULERS } = await import("../lib/schedulers/index.js");
		const ids = SCHEDULERS.map((s) => s.id);
		assert.ok(ids.includes("taskscheduler"));
	});
});
