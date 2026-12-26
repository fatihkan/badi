// The private working directory for child processes (lib/private-dir.js), and
// what is left of it after a run that was interrupted.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const MODULE = pathToFileURL(
	join(import.meta.dirname, "..", "lib", "private-dir.js"),
).href;
const TMP = mkdtempSync(join(tmpdir(), "badi-private-dir-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const work = join(TMP, "badi", "work");

function run(task) {
	const code = `import { withPrivateDir } from ${JSON.stringify(MODULE)};
withPrivateDir((dir) => { ${task} });`;
	return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
		encoding: "utf-8",
		timeout: 20000,
		env: { ...process.env, XDG_CONFIG_HOME: TMP },
	});
}

const OLD = 48 * 60;
const age = (path, minutes) => {
	const at = new Date(Date.now() - minutes * 60_000);
	utimesSync(path, at, at);
};

describe("withPrivateDir", () => {
	it("removes the directory of an interrupted run after a day", () => {
		assert.equal(run("process.exit(3);").status, 3);
		const [left] = readdirSync(work);
		assert.match(left, /^run-/);

		// Too young: it may belong to a run that is still going.
		age(join(work, left), 23 * 60);
		assert.equal(run("").status, 0);
		assert.deepEqual(readdirSync(work), [left]);

		age(join(work, left), 24 * 60 + 1);
		assert.equal(run("").status, 0);
		assert.deepEqual(readdirSync(work), []);
	});

	it("leaves everything else in that directory alone", {
		skip: process.platform === "win32" && "needs symlinks",
	}, () => {
		const mine = join(TMP, "mine");
		mkdirSync(mine);
		writeFileSync(join(mine, "keep"), "");
		age(mine, OLD);
		symlinkSync(mine, join(work, "run-aaaaaa"));
		mkdirSync(join(work, "run-of-mine"));
		age(join(work, "run-of-mine"), OLD);
		writeFileSync(join(work, "run-bbbbbb"), "");
		age(join(work, "run-bbbbbb"), OLD);
		assert.equal(run("").status, 0);
		assert.deepEqual(readdirSync(work).sort(), [
			"run-aaaaaa",
			"run-bbbbbb",
			"run-of-mine",
		]);
		assert.ok(existsSync(join(mine, "keep")));
	});
});
