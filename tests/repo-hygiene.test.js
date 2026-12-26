import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// Working state of the maintainer must stay out of the public repository and
// out of an image built from a checkout.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) =>
	spawnSync("git", args, { cwd: ROOT, encoding: "utf-8" });
const inCheckout = existsSync(join(ROOT, ".git"));

describe("tracked files", { skip: !inCheckout && "not a git checkout" }, () => {
	it("no tracked file is covered by an ignore rule, except known ones", () => {
		const r = git("ls-files", "-c", "-i", "--exclude-per-directory=.gitignore");
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(r.stdout.split("\n").filter(Boolean), [
			// Tracked before the rule existed; the maintainer decides about it.
			".claude/workspace/launch/ANALYSIS-open-design.md",
		]);
	});

	it("new analysis notes and daily notes are ignored", () => {
		for (const path of [
			".claude/workspace/ANALYSIS-example.md",
			".claude/workspace/launch/ANALYSIS-example.md",
			".claude/daily-notes/010126.md",
		]) {
			assert.equal(git("check-ignore", "-q", path).status, 0, path);
		}
		const board = git("check-ignore", "-q", ".claude/workspace/TaskBoard.md");
		assert.equal(board.status, 1);
	});
});

describe(".dockerignore", () => {
	// The subset of the .dockerignore syntax the file uses: a pattern is anchored
	// at the root, also covers everything below its match, and the last match wins.
	const rules = readFileSync(join(ROOT, ".dockerignore"), "utf-8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"))
		.map((line) => {
			const negated = line.startsWith("!");
			const source = line
				.slice(negated ? 1 : 0)
				.replace(/[.+^${}()|[\]\\]/g, "\\$&")
				.replace(/\*\*\/|\*/g, (m) => (m === "*" ? "[^/]*" : "(?:.*/)?"));
			return { negated, re: new RegExp(`^${source}(?:/.*)?$`) };
		});
	const excluded = (path) =>
		rules.reduce((out, r) => (r.re.test(path) ? !r.negated : out), false);

	it("keeps local state out of the build context", () => {
		for (const path of [
			".git/config",
			"a/b/.git/config",
			"_bootstrap/README.md",
			"_bootstrap/badi-skills/.git/HEAD",
			".claude/skills/content/SKILL.md",
			".claude/skills/INDEX.md",
			".claude/hooks/.badi-hooks-version",
			"security-report/index.html",
			"VULN-FINDINGS.json",
			"VULN-FINDINGS.md",
			"TRIAGE.json",
			"TRIAGE.md",
		]) {
			assert.equal(excluded(path), true, path);
		}
	});

	it("keeps what the CLI needs in the build context", () => {
		for (const path of [
			"package.json",
			"bin/badi.js",
			"dist/homebrew/badi.rb",
			".claude/settings.json",
			".claude/hooks/guard-bash.mjs",
			".claude/skills/.gitkeep",
			".claude/skills/README.md",
			".claude/skills-vault/content/SKILL.md",
		]) {
			assert.equal(excluded(path), false, path);
		}
	});
});
