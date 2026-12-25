import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
const TMP = resolve(__dirname, "..", ".test-tmp-doctor");

// The CLI reads preferences and writes telemetry under the home directory;
// give it one of its own so a run never touches the developer's.
const HOME = mkdtempSync(join(tmpdir(), "badi-doctor-home-"));
const ENV = {
	...process.env,
	HOME,
	USERPROFILE: HOME,
	BADI_STATE_HOME: join(HOME, "state"),
	XDG_CONFIG_HOME: join(HOME, "xdg"),
	BADI_PREFS_HOME: HOME,
	BADI_NO_UPDATE_NOTIFIER: "1",
	BADI_TELEMETRY: "off",
	FORCE_COLOR: "0",
};

function run(args = []) {
	const res = spawnSync(process.execPath, [CLI, ...args], {
		encoding: "utf-8",
		timeout: 20000,
		env: ENV,
	});
	return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

describe("badi doctor", () => {
	before(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true });
		mkdirSync(TMP, { recursive: true });
		run(["init", "--target", TMP, "--harness", "claude", "--no-save"]);
	});

	after(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true });
		rmSync(HOME, { recursive: true, force: true });
	});

	it("returns a successful result for a healthy install", () => {
		const res = run(["doctor", "--target", TMP]);
		assert.equal(res.status, 0, res.out);
		assert.match(res.out, /\d+ passed {2}\d+ warnings {2}0 failed/);
	});

	it("checks settings.json", () => {
		const res = run(["doctor", "--target", TMP]);
		assert.ok(res.out.includes("settings.json"));
	});

	it("checks CLAUDE.md", () => {
		const res = run(["doctor", "--target", TMP]);
		assert.ok(res.out.includes("CLAUDE.md"));
	});

	it("passes the hook script comparison on a current install", () => {
		const res = run(["doctor", "--target", TMP]);
		assert.match(res.out, /OK {2}Hook scripts match the installed badi/);
	});

	it("fails on a stale hook script, names it and gives the fix", () => {
		const hook = join(TMP, ".claude", "hooks", "guard-bash.mjs");
		writeFileSync(hook, "// a hook script from an older badi\n");

		const res = run(["doctor", "--target", TMP]);

		// The file exists, so the presence check alone still passes.
		assert.match(res.out, /OK {2}Hook: guard-bash\.mjs/);
		assert.match(res.out, /XX {2}Hook scripts match the installed badi/);
		assert.match(res.out, /differ:\s+hooks\/guard-bash\.mjs/);
		assert.match(res.out, /fix:\s+badi update/);
		assert.match(res.out, /1 failed/);
		assert.equal(res.status, 1, res.out);
	});

	it("is healthy again after badi update", () => {
		const update = run(["update", "--target", TMP]);
		assert.equal(update.status, 0, update.out);

		const res = run(["doctor", "--target", TMP]);

		assert.equal(res.status, 0, res.out);
		assert.match(res.out, /OK {2}Hook scripts match the installed badi/);
	});
});
