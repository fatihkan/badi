// The tracked part of the skill bundle, and the scan output kept out of git.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { broadToolGrants, parseRichFrontmatter } from "../lib/skills/schema.js";

const ROOT = join(import.meta.dirname, "..");
const BUNDLE = join(ROOT, "_bootstrap", "badi-skills");

describe("skill bundle", () => {
	it("badi-discipline pre-approves read-only tools only", () => {
		const text = readFileSync(
			join(BUNDLE, "skills", "badi-discipline", "SKILL.md"),
			"utf-8",
		);
		const grant = parseRichFrontmatter(text).meta["allowed-tools"];
		assert.equal(grant, "Read Grep Glob");
		assert.deepEqual(broadToolGrants(grant), []);
	});

	it("its CLAUDE.md calls allowed-tools a grant", () => {
		const text = readFileSync(join(BUNDLE, "CLAUDE.md"), "utf-8");
		assert.match(text, /`allowed-tools`.*grant, not a restriction/);
	});
});

it("scan reports at the root are ignored, elsewhere they are not", {
	skip: !existsSync(join(ROOT, ".git")),
}, () => {
	const ignored = (path) =>
		spawnSync("git", ["check-ignore", "-q", path], { cwd: ROOT }).status === 0;
	assert.equal(ignored("security-report/report.md"), true);
	assert.equal(ignored("docs/security-report/report.md"), false);
});
