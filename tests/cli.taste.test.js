// `badi taste` reads the skill from the place the package ships it in.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const BIN = join(import.meta.dirname, "..", "bin", "badi.js");
const TMP = mkdtempSync(join(tmpdir(), "badi-taste-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const taste = (...args) =>
	spawnSync(process.execPath, [BIN, "taste", ...args], {
		cwd: TMP,
		encoding: "utf-8",
		timeout: 15000,
		env: { ...process.env, BADI_NO_UPDATE_NOTIFIER: "1", FORCE_COLOR: "0" },
	});

describe("badi taste", () => {
	it("status finds all variants and says whether the project uses them", () => {
		const before = taste("status").stdout;
		assert.match(before, /Result: 9\/9/);
		assert.match(before, /badi skills add frontend-taste/);
		mkdirSync(join(TMP, ".claude", "skills", "frontend-taste"), {
			recursive: true,
		});
		assert.match(taste("status").stdout, /Active in this project/);
	});

	it("show prints the skill of a variant", () => {
		const r = taste("show", "brutalist");
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /^name: industrial-brutalist-ui$/m);
		assert.equal(taste("show", "none").status, 1);
	});
});
