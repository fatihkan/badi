// File names, front matter and log entries of a project are text somebody else
// may have written. The listings print them with control and formatting
// characters escaped, so they cannot act on the terminal.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

const BIN = join(import.meta.dirname, "..", "bin", "badi.js");
const skip = process.platform === "win32"; // no such file names there
const TMP = mkdtempSync(join(tmpdir(), "badi-terminal-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const EVIL = "\u001b[2J\u202e";
const project = join(TMP, "project");
const put = (rel, text) => {
	const file = join(project, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const badi = (args, env = {}, cwd = project) =>
	spawnSync(process.execPath, [BIN, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 15000,
		env: {
			...process.env,
			HOME: TMP,
			USERPROFILE: TMP,
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
			...env,
		},
	});

describe("listings escape project text", { skip }, () => {
	before(() => {
		const body = `needle ${EVIL} text\n${"[a placeholder] ".repeat(8)}\n`;
		for (const dir of ["icerikler", "senaryolar", "gorseller"])
			put(`.claude/workspace/${dir}/needle-post${EVIL}.md`, body);
		put(
			`.claude/workspace/sablonlar/x${EVIL}.md`,
			`---\nname: n${EVIL}\nextends: e${EVIL}\ndescription: d${EVIL}\n---\nneedle`,
		);
		put(
			`.claude/workspace/sablonlar/loop${EVIL}.md`,
			`---\nname: loop\nextends: loop${EVIL}\n---\nneedle`,
		);
		put(`.claude/commands/c${EVIL}.md`, `TODO [a](./d${EVIL}.md)`);
		put(`.claude/commands/d${EVIL}.md`, "short");
		put(`.claude/agents/a${EVIL}.md`, "short");
		const entry = {
			date: new Date().toISOString(),
			platform: `p${EVIL}`,
			file: `f${EVIL}`,
			likes: `9${EVIL}`,
			comments: 3,
			reach: `r${EVIL}`,
		};
		put(
			".claude/workspace/performans.jsonl",
			`null\n${JSON.stringify(entry)}\n${JSON.stringify({ ...entry, platform: `q${EVIL}` })}\n`,
		);
		// Made up; put together here so that no key-shaped text is in this file.
		put(`leak${EVIL}.js`, `k = "${"AK"}${"IA"}Z3YXK4R7Q2P5WVTM"`);
	});

	before(() => {
		// The name also decides that these are read as a package.
		put(
			"package.json",
			JSON.stringify({ name: `pkg${EVIL}`, version: "1.0.0" }),
		);
		put("CHANGELOG.md", "[1.0.1]\n");
		put(`dist/app${EVIL}.js`, "x");
		put(".env.example", `NAME${EVIL}=1\n`);
		put("dist/scoop/badi.json", JSON.stringify({ version: `9${EVIL}` }));
	});

	for (const [args, shown] of [
		[["dev", "env-check"], "NAME\\u001b"],
		[["dev", "bundle"], "app\\u001b"],
		[["release", "check", "--skip-test", "--skip-lint"], "pkg\\u001b"],
		[["release", "check", "--skip-test", "--skip-lint"], "version 9\\u001b"],
		[["plan", "show", `no${EVIL}`], "Invalid slug: no\\u001b"],
		[["plan", "status", `no${EVIL}`], "Invalid slug: no\\u001b"],
		[["plan", "approve", `no${EVIL}`], "Invalid slug: no\\u001b"],
		[[`no${EVIL}`], "Unknown command: no\\u001b"],
		[["kb", "orphans"], "c\\u001b"],
		[["kb", "stats"], "d\\u001b"],
		[["kb", "backlinks", `d${EVIL}.md`], "c\\u001b"],
		[["content", "list"], "needle-post\\u001b"],
		[["content", "start"], "needle-post\\u001b"],
		[["content", "close"], "needle-post\\u001b"],
		[["content", "open", "needle", "--cat"], "needle \\u001b"],
		[["content", "search", "needle"], "needle-post\\u001b"],
		[["content", "search", "needle", "--format", "json"], "\\u202e"],
		[["content", "template", "list"], "d\\u001b"],
		[["content", "post", "needle post2j"], "needle-post\\u001b"],
		[["content", "post", "t", "--template", `x${EVIL}`], "not found: e\\u001b"],
		[["content", "post", "t", "--template", `loop${EVIL}`], "loop\\u001b"],
		[["content", "perf"], "f\\u001b"],
		[["content", "perf", "list"], "f\\u001b"],
		[["content", "perf", "--roi"], "p\\u001b"],
		[["content", "perf", "--trend"], "p\\u001b"],
		[["ai", "token"], "c\\u001b"],
		[["ai", "prompt-test"], "c\\u001b"],
		[["secret-scan"], "leak\\u001b"],
		[["secret-scan", "--format", "json"], "\\u202e"],
	]) {
		it(`badi ${args.join(" ").replace(EVIL, "...")}`, () => {
			const r = badi(args);
			const out = r.stdout + r.stderr;
			assert.ok(!out.includes("\u001b"), JSON.stringify(out));
			assert.ok(!out.includes("\u202e"), JSON.stringify(out));
			assert.ok(out.includes(shown), out);
		});
	}
});

describe("publish --dry-run", { skip }, () => {
	it("escapes the package name and the message, publish check too", () => {
		const dir = join(TMP, "release");
		mkdirSync(dir);
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({ name: `pkg${EVIL}`, version: "1.0.0" }),
		);
		writeFileSync(join(dir, "CHANGELOG.md"), "[1.0.1]\n");
		const git = (...args) => {
			const r = spawnSync(
				"git",
				[
					"-c",
					"user.name=t",
					"-c",
					"user.email=t@example.invalid",
					"-c",
					"commit.gpgsign=false",
					"-c",
					"core.hooksPath=/dev/null",
					...args,
				],
				{ cwd: dir, encoding: "utf-8" },
			);
			assert.equal(r.status, 0, r.stderr);
		};
		git("init", "-q");
		git("add", ".");
		git("commit", "-q", "-m", "first");
		const r = badi(["publish", "--dry-run", "-m", `note${EVIL}`], {}, dir);
		const out = r.stdout + r.stderr;
		assert.equal(r.status, 0, out);
		assert.ok(!out.includes("\u001b"), JSON.stringify(out));
		assert.ok(!out.includes("\u202e"), JSON.stringify(out));
		assert.ok(out.includes("pkg\\u001b"), out);
		assert.ok(out.includes("note\\u001b"), out);

		const check = badi(["publish", "check"], {}, dir).stdout;
		assert.ok(!check.includes("\u001b"), JSON.stringify(check));
		assert.ok(check.includes("pkg\\u001b"), check);
	});
});

describe("a command that throws", { skip }, () => {
	it("is logged with the error's code, not its message", () => {
		const elsewhere = join(TMP, "elsewhere");
		mkdirSync(elsewhere);
		symlinkSync(elsewhere, join(project, ".claude", "plugins"));
		const r = badi(["plugin", "remove", "demo"], { BADI_TELEMETRY: "" });
		assert.equal(r.status, 1);
		assert.match(r.stderr, /is a symbolic link/);

		const logs = readdirSync(TMP, { recursive: true })
			.map(String)
			.filter((f) => f.endsWith("badi-events.jsonl"));
		assert.equal(logs.length, 1, String(logs));
		const text = readFileSync(join(TMP, logs[0]), "utf-8");
		assert.doesNotMatch(text, /symbolic link|error_message/);
		const failed = text
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line))
			.filter((e) => e.type === "badi.command.failed");
		assert.deepEqual(
			failed.map((e) => [e.cmd, e.error]),
			[["plugin", "LINK"]],
		);
	});
});
