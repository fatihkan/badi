// What `badi ai` prints of the API's answer, and what it says to a source that
// is not a file. The API and git are stand-ins.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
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
	`import { writeFileSync } from "node:fs";
const text = process.env.ANSWER;
const ok = !process.env.FAIL;
globalThis.fetch = async (url, { headers }) => {
	if (process.env.CALLED) writeFileSync(process.env.CALLED, headers["x-api-key"]);
	if (process.env.THROW) throw new Error(process.env.THROW);
	return {
		ok, status: 500, text: async () => text,
		json: async () => ({ model: "m", content: [{ text }] }),
	};
};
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

describe("the API key", { skip: process.platform === "win32" }, () => {
	writeFileSync(join(project, "t.md"), "text");
	const called = join(TMP, "called");
	const COMMANDS = [["review"], ["translate", "t.md", "--to", "de"]];
	// Made up.
	const KEY = "made-up-key-0123456789";

	for (const args of COMMANDS) {
		it(`${args[0]}: one that no header can carry is refused, not shown`, () => {
			for (const bad of [`${KEY}\nsecond-line`, `${KEY} x`, `${KEY}\u0007x`]) {
				for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_API_KEY"]) {
					const r = ai(args, {
						ANTHROPIC_API_KEY: "",
						[name]: bad,
						ANSWER: "x",
						CALLED: called,
					});
					assert.equal(r.status, 1);
					assert.match(r.stderr, /The API key contains white space/);
					assert.doesNotMatch(r.stdout + r.stderr, /made-up|second-line/);
					assert.equal(existsSync(called), false, "no request");
				}
			}
		});

		it(`${args[0]}: white space around it is dropped`, () => {
			const r = ai(args, {
				ANTHROPIC_API_KEY: ` ${KEY}\n`,
				ANSWER: "x",
				CALLED: called,
			});
			assert.equal(r.status, 0, r.stderr);
			assert.equal(readFileSync(called, "utf-8"), KEY);
			rmSync(called);
			assert.match(
				ai(args, { ANTHROPIC_API_KEY: " \n" }).stderr,
				/ANTHROPIC_API_KEY is not set/,
			);
		});

		it(`${args[0]}: an error text that repeats it is masked`, () => {
			for (const env of [
				// The cut at 500 characters falls into the key.
				{ FAIL: "1", ANSWER: `${"x".repeat(490)}${KEY}` },
				{ FAIL: "1", ANSWER: `bad key ${KEY}!` },
				{ THROW: `Headers.append: "${KEY}" is wrong` },
			]) {
				const r = ai(args, { ANTHROPIC_API_KEY: KEY, ...env });
				assert.equal(r.status, 1);
				assert.match(r.stderr, /\[hidden\]/);
				assert.doesNotMatch(r.stdout + r.stderr, /made-up/);
			}
		});
	}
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
