// What `badi ai` prints of the API's answer, and what it says to a source that
// is not a file. The API and git are stand-ins.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const TMP = mkdtempSync(join(tmpdir(), "badi-ai-output-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const project = join(TMP, "project");
const bin = join(TMP, "bin");
const stub = join(TMP, "stub.mjs");
mkdirSync(join(project, ".git"), { recursive: true });
mkdirSync(join(project, "docs"));
mkdirSync(bin);
writeFileSync(
	join(bin, "git"),
	`#!/bin/sh\necho "${"diff line ".repeat(10)}"\n`,
);
chmodSync(join(bin, "git"), 0o755);
writeFileSync(
	stub,
	`const text = process.env.ANSWER;
const ok = !process.env.FAIL;
globalThis.fetch = async () => ({
	ok, status: 500, text: async () => text,
	json: async () => ({ model: "m", content: [{ text }] }),
});
`,
);

function ai(args, { cwd = project, ...env } = {}) {
	return spawnSync(process.execPath, ["--import", stub, CLI, "ai", ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 20000,
		env: {
			PATH: bin,
			HOME: TMP,
			USERPROFILE: TMP,
			ANTHROPIC_API_KEY: "dummy",
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			NO_COLOR: "1",
			...env,
		},
	});
}

const ANSWER = "1. first\n\tsecond\u001b[2J\rthird\u202e\u200b end";
const SHOWN = "1. first\n\tsecond\\u001b[2J\\u000dthird\\u202e\\u200b end";

describe("badi ai review", { skip: process.platform === "win32" }, () => {
	it("shows control and formatting characters, keeps line breaks", () => {
		const r = ai(["review"], { ANSWER });
		assert.equal(r.status, 0, r.stderr);
		assert.ok(r.stdout.includes(SHOWN), JSON.stringify(r.stdout));
		assert.ok(!r.stdout.includes("\u001b[2J"));
	});

	it("does the same with an error text", () => {
		const r = ai(["review"], { ANSWER, FAIL: "1" });
		assert.equal(r.status, 1);
		assert.ok(r.stderr.includes(SHOWN), JSON.stringify(r.stderr));
	});
});

describe("badi ai translate", () => {
	it("says that a file is expected when it gets a directory", () => {
		for (const [source, cwd] of [
			[".", project],
			["docs", project],
			["..", join(project, "docs")],
			[".", join(project, "docs")],
		]) {
			const r = ai(["translate", source], { cwd, ANSWER });
			assert.equal(r.status, 1);
			assert.ok(
				r.stderr.includes(`'${source}' is not a file. Give the text file`),
				r.stderr,
			);
		}
	});
});
