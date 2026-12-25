import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const BIN = join(import.meta.dirname, "..", "bin", "badi.js");
const TMP = mkdtempSync(join(tmpdir(), "badi-wp-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const run = (...args) =>
	execFileSync(process.execPath, [BIN, ...args], {
		encoding: "utf-8",
		timeout: 10000,
		cwd: TMP,
		env: {
			PATH: join(TMP, "empty-path"),
			HOME: TMP,
			USERPROFILE: TMP,
			XDG_CONFIG_HOME: join(TMP, ".config"),
			BADI_STATE_HOME: join(TMP, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
		},
	}).trim();

describe("badi wp", () => {
	it("shows help", () => {
		const out = run("wp", "--help");
		assert.ok(out.includes("WordPress Management"));
		assert.ok(out.includes("badi wp add"));
		assert.ok(out.includes("badi wp status"));
	});

	it("shows help without arguments", () => {
		const out = run("wp");
		assert.ok(out.includes("WordPress Management"));
	});

	it("adds a site", () => {
		const out = run(
			"wp",
			"add",
			"test-site",
			"https://test.example.com",
			"--method",
			"rest",
		);
		assert.ok(out.includes("Site added") || out.includes("Site updated"));
		assert.ok(out.includes("test-site"));
	});

	it("lists sites", () => {
		const out = run("wp", "list");
		assert.ok(out.includes("test-site"));
	});

	it("deletes a site", () => {
		const out = run("wp", "remove", "test-site");
		assert.ok(out.includes("Site deleted"));
	});

	it("an unknown site errors", () => {
		assert.throws(() => run("wp", "status", "nonexistent"), { status: 1 });
	});
});
