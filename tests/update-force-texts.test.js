// What `badi update` says about --force, compared with what --force does: which
// files lose an edit, and which of those are saved first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, describe, it } from "node:test";
import { HARNESSES } from "../lib/harnesses/index.js";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const MARK = "OWN_EDIT";

const box = mkdtempSync(join(tmpdir(), "badi-force-texts-"));
after(() => rmSync(box, { recursive: true, force: true }));

function badi(cwd, ...args) {
	const home = join(box, "home");
	const r = spawnSync(process.execPath, [CLI, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 60000,
		env: {
			...process.env,
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: join(home, "xdg"),
			BADI_STATE_HOME: join(home, "state"),
			BADI_PREFS_HOME: home,
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
			PATH: join(home, "no-such-bin"),
		},
	});
	assert.equal(r.status, 0, r.stdout + r.stderr);
	return r.stdout;
}

function files(root, dir = root) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const path = join(dir, e.name);
		return e.isDirectory()
			? files(root, path)
			: [relative(root, path).replaceAll("\\", "/")];
	});
}

const text = (root, rel) => readFileSync(join(root, rel), "utf-8");

function edit(root, rel) {
	const before = text(root, rel);
	const edited = rel.endsWith(".json")
		? JSON.stringify({ ...JSON.parse(before), [MARK]: 1 }, null, 2)
		: `${before}\n// ${MARK}\n`;
	writeFileSync(join(root, rel), edited);
}

/** The two lists the output gives for a harness; all lines that hold them. */
function listed(out, name) {
	const list = (what) => {
		const start = `    ${name}, ${what}: `;
		const lines = out.split("\n").filter((l) => l.startsWith(start));
		assert.ok(lines.length <= 1, out);
		return lines.length === 0 ? [] : lines[0].slice(start.length).split(", ");
	};
	return {
		lost: list("without a copy"),
		saved: list("after a copy is saved"),
	};
}

const isIn = (rel, entry) => rel === entry || rel.startsWith(`${entry}/`);
// Nobody's text: the version stamp of the hook scripts and an empty file.
const IGNORED = /\/(\.badi-hooks-version|\.gitkeep)$/;

for (const h of HARNESSES) {
	describe(`update --force, ${h.id}`, () => {
		const project = join(box, h.id);
		let installed;
		let forced;
		before(() => {
			mkdirSync(join(box, "home"), { recursive: true });
			mkdirSync(project);
			badi(project, "init", "--harness", h.id, "--no-save");
			installed = files(project).filter((rel) => !IGNORED.test(rel));
			for (const rel of installed) edit(project, rel);
			writeFileSync(join(project, "own.md"), MARK);
			forced = badi(project, "update", "--force", "--harness", h.id);
		});

		it("names every file that loses an edit, and says which are saved", () => {
			const { lost, saved } = listed(forced, h.name);
			const now = files(project);
			const copies = now.filter(
				(rel) =>
					isIn(rel, ".claude/backups") && text(project, rel).includes(MARK),
			);
			const used = new Set();
			for (const rel of installed) {
				if (text(project, rel).includes(MARK)) {
					assert.ok(![...lost, ...saved].some((e) => isIn(rel, e)), rel);
					continue;
				}
				const entries = [...lost, ...saved].filter((e) => isIn(rel, e));
				assert.equal(entries.length, 1, `${rel} is not named once\n${forced}`);
				used.add(entries[0]);
			}
			assert.deepEqual([...used].sort(), [...lost, ...saved].sort());
			const replacedAfterCopy = installed.filter((rel) =>
				saved.some((e) => isIn(rel, e)),
			);
			assert.equal(copies.length, replacedAfterCopy.length, copies.join("\n"));
		});

		it("names nothing that belongs to another harness", () => {
			const head = forced.slice(0, forced.indexOf("Harness:"));
			for (const name of ["settings.json", "CLAUDE.md", "Hook scripts"]) {
				const own = installed.some((rel) =>
					rel.includes(name === "Hook scripts" ? ".claude/hooks/" : name),
				);
				assert.equal(head.includes(name), own, `${name}\n${head}`);
			}
		});

		if (["claude", "qwen", "cursor"].includes(h.id)) {
			it("a plain update that recommends it gives the same lists", () => {
				const prompt = installed.find((rel) =>
					rel.startsWith(`.${h.id}/commands/hotfix`),
				);
				edit(project, prompt);
				const plain = badi(project, "update", "--harness", h.id);
				assert.match(plain, /Not updated:/);
				assert.match(
					plain,
					/replaces more than those, your own edits included/,
				);
				assert.deepEqual(listed(plain, h.name), listed(forced, h.name));
			});
		}
	});
}

it("without a .claude directory no copy is made, and none is promised", () => {
	const project = join(box, "no-claude-dir");
	mkdirSync(project);
	writeFileSync(join(project, "QWEN.md"), MARK);
	const out = badi(project, "update", "--force");
	const { lost, saved } = listed(out, "Qwen Code");
	assert.ok(lost.includes("QWEN.md"), out);
	assert.deepEqual(saved, []);
	assert.deepEqual(
		files(project).filter((rel) => text(project, rel).includes(MARK)),
		[],
	);
});
