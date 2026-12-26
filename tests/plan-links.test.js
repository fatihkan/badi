// `badi plan` in a project that ships symbolic links. A link at .claude, at
// .claude/plans or at a file of the plan is refused, also when it leads to a
// place inside the project; nothing is written, deleted or recorded, and
// nothing the link leads to is listed or shown.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const skip = process.platform === "win32" && "needs symlinks";
const REFUSING = [["list"], ["show", "x"], ["status", "x"]];
const WRITING = [
	["new", "x"],
	["approve", "x"],
	["deny", "x", "no"],
	["reset", "x"],
];

const TMP = mkdtempSync(join(tmpdir(), "badi-plan-links-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
let seq = 0;
let base;
let project;
let plans;

beforeEach(() => {
	base = join(TMP, String(++seq));
	project = join(base, "project");
	plans = join(project, ".claude", "plans");
	mkdirSync(plans, { recursive: true });
	mkdirSync(join(base, "outside"));
	writeFileSync(join(plans, "x.md"), "# x\n");
});

function plan(...args) {
	const r = spawnSync(process.execPath, [CLI, "plan", ...args], {
		cwd: project,
		encoding: "utf-8",
		timeout: 30000,
		env: {
			PATH: join(base, "no-programs"),
			HOME: base,
			USERPROFILE: base,
			XDG_CONFIG_HOME: join(base, "xdg"),
			BADI_STATE_HOME: join(base, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			NO_COLOR: "1",
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// Everything below the test's directory: project, link targets and records.
function snapshot(dir = base, at = "", out = {}) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, e.name);
		const rel = `${at}${e.name}`;
		if (e.isDirectory()) snapshot(path, `${rel}/`, out);
		else
			out[rel] = e.isSymbolicLink()
				? readlinkSync(path)
				: readFileSync(path, "utf-8");
	}
	return out;
}

function assertRefused(link, commands = [...WRITING, ...REFUSING]) {
	const before = snapshot();
	for (const args of commands) {
		const r = plan(...args);
		assert.equal(r.status, 1, `${args[0]}: ${r.out}`);
		assert.equal(
			r.out.trim(),
			`Error: ${link} is a symbolic link; badi does not follow links inside a project`,
			args[0],
		);
		assert.deepEqual(snapshot(), before, args[0]);
	}
}

describe("badi plan refuses links", { skip }, () => {
	for (const where of ["inside", "outside"]) {
		it(`a linked .claude/plans, target ${where} the project`, () => {
			assert.equal(plan("approve", "x").status, 0);
			const target = where === "inside" ? "docs" : "../outside/docs";
			cpSync(plans, join(project, target), { recursive: true });
			rmSync(plans, { recursive: true });
			symlinkSync(join("..", target), plans);
			assertRefused(".claude/plans");
		});

		it(`a linked .claude, target ${where} the project`, () => {
			const target = where === "inside" ? "docs" : "../outside/docs";
			renameSync(join(project, ".claude"), join(project, target));
			symlinkSync(target, join(project, ".claude"));
			assertRefused(".claude");
		});
	}

	it("a link that leads nowhere", () => {
		rmSync(plans, { recursive: true });
		symlinkSync("../gone", plans);
		assertRefused(".claude/plans");
		assert.equal(existsSync(join(project, "gone")), false);
	});

	for (const suffix of [".md", ".approved", ".denied"]) {
		it(`a link at x${suffix}, with and without a target`, () => {
			const file = join(plans, `x${suffix}`);
			for (const target of ["README.md", "gone"]) {
				rmSync(file, { force: true });
				writeFileSync(join(project, "README.md"), "mine\n");
				symlinkSync(`../../${target}`, file);
				assertRefused(`.claude/plans/x${suffix}`, WRITING);
			}
		});
	}

	it("list, show and status do not read through a linked plan file", () => {
		writeFileSync(join(base, "outside", "secret.txt"), "OUTSIDE-TEXT\n");
		rmSync(join(plans, "x.md"));
		symlinkSync("../../../outside/secret.txt", join(plans, "x.md"));
		assertRefused(".claude/plans/x.md", [["show", "x"]]);
		const status = JSON.parse(plan("status", "x", "--format", "json").out);
		assert.equal(status.state, "pending");
		assert.equal(status.hasPlan, false);
		const list = plan("list");
		assert.equal(list.status, 0, list.out);
		assert.match(
			list.out,
			/x .*pending.*\(x\.md is a symbolic link; remove it\)/,
		);
		assert.doesNotMatch(list.out, /OUTSIDE-TEXT/);
	});

	it("status and list name linked files and do not advise approving", () => {
		symlinkSync("gone", join(plans, "x.approved"));
		const status = plan("status", "x");
		assert.equal(status.status, 1);
		assert.match(
			status.out,
			/x\.approved is a symbolic link; remove it from \.claude\/plans\/ first/,
		);
		assert.doesNotMatch(status.out, /run `badi plan approve/);
		assert.match(
			plan("list").out,
			/\(x\.approved is a symbolic link; remove it\)/,
		);

		symlinkSync("gone", join(plans, "x.denied"));
		assert.match(
			plan("list").out,
			/x\.approved and x\.denied are symbolic links; remove them/,
		);
		const { links } = JSON.parse(plan("status", "x", "--format", "json").out);
		assert.deepEqual(links, ["x.approved", "x.denied"]);

		// The advice works.
		rmSync(join(plans, "x.approved"));
		rmSync(join(plans, "x.denied"));
		assert.equal(plan("approve", "x").status, 0);
		assert.doesNotMatch(plan("list").out, /symbolic link/);
	});

	it("a project directory reached through a link of the user's own works", () => {
		const alias = join(base, "alias");
		symlinkSync(project, alias);
		project = alias;
		for (const [args, files] of [
			[
				["new", "y"],
				["x.md", "y.md"],
			],
			[
				["approve", "y"],
				["x.md", "y.approved", "y.md"],
			],
			[
				["deny", "y", "no"],
				["x.md", "y.denied", "y.md"],
			],
			[
				["reset", "y"],
				["x.md", "y.md"],
			],
		]) {
			const r = plan(...args);
			assert.equal(r.status, 0, r.out);
			assert.deepEqual(readdirSync(plans).sort(), files);
		}
	});
});
