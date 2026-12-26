import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const BIN = join(import.meta.dirname, "..", "bin", "badi.js");
const run = (...args) =>
	execFileSync("node", [BIN, ...args], {
		encoding: "utf-8",
		timeout: 10000,
	}).trim();

describe("badi ai", () => {
	it("shows help", () => {
		const out = run("ai");
		assert.ok(out.includes("AI/LLM"));
		assert.ok(out.includes("badi ai token"));
		assert.ok(out.includes("badi ai review"));
	});

	it("token runs", () => {
		const out = run("ai", "token");
		assert.ok(out.includes("Token") || out.includes("token"));
	});

	it("memory-diff runs", () => {
		const out = run("ai", "memory-diff");
		assert.ok(out.includes("Memory") || out.includes("Bilgi"));
	});

	it("prompt-test runs", () => {
		const out = run("ai", "prompt-test");
		assert.ok(out.includes("Prompt") || out.includes("kontrol"));
	});

	it("unknown command throws an error", () => {
		assert.throws(() => run("ai", "invalid"), { status: 1 });
	});

	it("translate throws an error without a file", () => {
		assert.throws(() => run("ai", "translate"), { status: 1 });
	});
});

// The text of the source goes to an API. A repository can hold a link at the
// name of a document; it must not decide which file is sent. The API is a
// stand-in that writes down what it was sent.
describe("badi ai translate: the source", () => {
	const TMP = mkdtempSync(join(tmpdir(), "badi-translate-"));
	after(() => rmSync(TMP, { recursive: true, force: true }));
	const project = join(TMP, "project");
	const outside = join(TMP, "outside");
	const sent = join(TMP, "sent.json");
	const stub = join(TMP, "stub.mjs");
	for (const dir of [".git", "docs"])
		mkdirSync(join(project, dir), { recursive: true });
	mkdirSync(outside);
	writeFileSync(join(outside, "private.md"), "PRIVATE");
	writeFileSync(
		stub,
		`import { writeFileSync } from "node:fs";
globalThis.fetch = async (_url, { body }) => {
	writeFileSync(process.env.SENT, body);
	return { ok: true, json: async () => ({ model: "m", content: [{ text: "translated" }] }) };
};
`,
	);

	function translate(source, cwd = project) {
		rmSync(sent, { force: true });
		return spawnSync(
			process.execPath,
			["--import", stub, BIN, "ai", "translate", source, "--to", "de"],
			{
				cwd,
				encoding: "utf-8",
				timeout: 15000,
				env: {
					...process.env,
					HOME: TMP,
					USERPROFILE: TMP,
					ANTHROPIC_API_KEY: "dummy",
					BADI_NO_UPDATE_NOTIFIER: "1",
					BADI_TELEMETRY: "off",
					SENT: sent,
				},
			},
		);
	}

	const posix = { skip: process.platform === "win32" };

	it("is refused when it is a link or lies behind one", posix, () => {
		symlinkSync(join(outside, "private.md"), join(project, "README.md"));
		symlinkSync(outside, join(project, "linked"));
		for (const [source, cwd, named] of [
			["README.md", project, "README.md"],
			["linked/private.md", project, "linked"],
			["../linked/private.md", join(project, "docs"), "linked"],
			["../README.md", join(project, "docs"), "README.md"],
		]) {
			const r = translate(source, cwd);
			assert.equal(r.status, 1, source);
			assert.ok(r.stderr.includes(`${named} is a symbolic link`), r.stderr);
			assert.equal(existsSync(sent), false, source);
		}
	});

	it("is read with a size limit", () => {
		for (const size of [30001, 5_000_000]) {
			writeFileSync(join(project, "big.md"), "x".repeat(size));
			const r = translate("big.md");
			assert.equal(r.status, 1);
			assert.match(r.stderr, /File too large/);
			assert.equal(existsSync(sent), false);
		}
	});

	it("is sent when it is a regular file, also from a subdirectory", () => {
		writeFileSync(join(project, "a.md"), "regular text");
		assert.equal(translate("a.md").status, 0);
		assert.match(readFileSync(sent, "utf-8"), /regular text/);
		assert.equal(translate("../a.md", join(project, "docs")).status, 0);
		assert.equal(readFileSync(join(project, "a-de.md"), "utf-8"), "translated");
	});

	it("a missing one is reported", () => {
		const r = translate("none.md");
		assert.equal(r.status, 1);
		assert.match(r.stderr, /File not found: none\.md/);
	});
});
