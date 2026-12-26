// `badi init` and `badi update` copy badi's own files into .claude/. The
// project may be a fresh clone, and git stores symbolic links: a linked
// directory stops the copy before anything is written, a link at the name of
// a shipped file is skipped, and nothing outside the project ever changes.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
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
import { join, relative, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const PKG_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const CLI = join(PKG_ROOT, "bin", "badi.js");
const AGENT = "auditor.md";
const shippedAgent = readFileSync(
	join(PKG_ROOT, ".claude", "agents", AGENT),
	"utf-8",
);

const sandboxes = [];
after(() => {
	for (const box of sandboxes) rmSync(box, { recursive: true, force: true });
});

function sandbox() {
	const box = mkdtempSync(join(tmpdir(), "badi-init-links-"));
	sandboxes.push(box);
	const s = {
		home: join(box, "home"),
		project: join(box, "project"),
		outside: join(box, "outside"),
	};
	for (const dir of Object.values(s)) mkdirSync(dir);
	s.dot = join(s.project, ".claude");
	return s;
}

function badi(s, ...args) {
	const res = spawnSync(process.execPath, [CLI, ...args], {
		cwd: s.project,
		encoding: "utf-8",
		timeout: 60000,
		env: {
			...process.env,
			HOME: s.home,
			USERPROFILE: s.home,
			XDG_CONFIG_HOME: join(s.home, "xdg"),
			BADI_STATE_HOME: join(s.home, "state"),
			BADI_PREFS_HOME: s.home,
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
			PATH: join(s.home, "bin"),
		},
	});
	return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

// Everything below dir with its content; links are recorded, not followed.
function snapshot(dir) {
	const out = {};
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			const rel = relative(dir, p);
			if (e.isDirectory()) {
				out[rel] = "dir";
				walk(p);
			} else if (e.isSymbolicLink()) out[rel] = `link ${readlinkSync(p)}`;
			else out[rel] = readFileSync(p, "base64");
		}
	};
	walk(dir);
	return out;
}

const COMMANDS = [
	["init", "--yes"],
	["init", "--yes", "--force"],
	["update", "--harness", "claude"],
	["update", "--harness", "claude", "--force"],
];
const POSIX = process.platform !== "win32";

// The sandbox directories themselves have to work for the rest to mean much.
it("installs and updates a project without links", () => {
	const s = sandbox();
	for (const args of COMMANDS) {
		const r = badi(s, ...args);
		assert.equal(r.status, 0, r.out);
		assert.doesNotMatch(r.out, /symbolic link/);
	}
	assert.equal(
		readFileSync(join(s.dot, "agents", AGENT), "utf-8"),
		shippedAgent,
	);
});

for (const args of COMMANDS) {
	describe(`badi ${args.join(" ")} in a project with links`, {
		skip: !POSIX && "symbolic links need a privilege on Windows",
	}, () => {
		// The place of the link, and how the project reaches it.
		const cases = {
			".claude": (s) => symlinkSync(s.outside, s.dot),
			".claude/agents": (s) => {
				mkdirSync(s.dot);
				symlinkSync("../../outside", join(s.dot, "agents"));
			},
			// Late in the copy: what comes before it must not be there either.
			".claude/skills-vault": (s) => {
				mkdirSync(s.dot);
				symlinkSync(s.outside, join(s.dot, "skills-vault"));
			},
			".claude/commands": (s) => {
				mkdirSync(s.dot);
				symlinkSync(join(s.outside, "gone"), join(s.dot, "commands"));
			},
		};
		for (const [at, plant] of Object.entries(cases)) {
			it(`stops at a linked ${at} and writes nothing`, () => {
				const s = sandbox();
				plant(s);
				writeFileSync(join(s.outside, AGENT), "theirs");
				const outsideBefore = snapshot(s.outside);
				const projectBefore = snapshot(s.project);

				const r = badi(s, ...args);

				assert.equal(r.status, 1, r.out);
				assert.ok(r.out.includes(`Error: ${at} is a symbolic link`), r.out);
				assert.match(r.out, /Nothing was copied into \.claude\//);
				assert.doesNotMatch(r.out, /Done!|Update complete/);
				assert.deepEqual(snapshot(s.outside), outsideBefore);
				assert.deepEqual(snapshot(s.project), projectBefore);
			});
		}

		it("stops at a link that stays inside the project", () => {
			const s = sandbox();
			mkdirSync(s.dot);
			mkdirSync(join(s.project, "src"));
			symlinkSync("../src", join(s.dot, "agents"));
			const r = badi(s, ...args);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, /\.claude\/agents is a symbolic link/);
			assert.deepEqual(readdirSync(join(s.project, "src")), []);
		});

		it("skips a dangling link at the name of a shipped agent", () => {
			const s = sandbox();
			const link = join(s.dot, "agents", AGENT);
			mkdirSync(join(s.dot, "agents"), { recursive: true });
			symlinkSync(join(s.outside, "new.md"), link);

			const r = badi(s, ...args);

			assert.equal(r.status, 0, r.out);
			assert.match(r.out, /\.claude\/agents\/auditor\.md is a symbolic link/);
			assert.deepEqual(readdirSync(s.outside), []);
			assert.ok(lstatSync(link).isSymbolicLink());
			// The rest of the install is there.
			assert.ok(existsSync(join(s.dot, "agents", "coach.md")));
			assert.ok(existsSync(join(s.dot, "skills-vault")));
			assert.ok(existsSync(join(s.dot, "settings.json")));
		});

		it("skips a link to an existing file, which stays as it is", () => {
			const s = sandbox();
			const theirs = join(s.outside, "theirs.md");
			const link = join(s.dot, "agents", AGENT);
			mkdirSync(join(s.dot, "agents"), { recursive: true });
			writeFileSync(theirs, "theirs\n");
			symlinkSync(theirs, link);

			const r = badi(s, ...args);

			assert.equal(r.status, 0, r.out);
			assert.match(r.out, /\.claude\/agents\/auditor\.md is a symbolic link/);
			assert.equal(readFileSync(theirs, "utf-8"), "theirs\n");
			assert.deepEqual(readdirSync(s.outside), ["theirs.md"]);
			assert.equal(readlinkSync(link), theirs);
		});
	});
}

describe("badi init and update: a linked .claude or .claude/hooks", {
	skip: !POSIX && "symbolic links need a privilege on Windows",
}, () => {
	for (const harness of ["claude", "qwen"]) {
		for (const command of ["init", "update"]) {
			for (const flags of [[], ["--force"], ["--dry-run"]]) {
				const args = [command, "--harness", harness, ...flags];
				for (const at of [".claude", ".claude/hooks"]) {
					it(`${args.join(" ")}: ${at}, dangling, outside or inside`, () => {
						for (const to of ["gone", "outside", "inside"]) {
							const s = sandbox();
							const inside = join(s.project, "src");
							mkdirSync(inside);
							if (at !== ".claude") mkdirSync(s.dot);
							symlinkSync(
								{ gone: join(s.outside, "gone"), outside: s.outside, inside }[
									to
								],
								join(s.project, ...at.split("/")),
							);
							const before = snapshot(s.project);

							const r = badi(s, ...args);

							assert.equal(r.status, 1, r.out);
							assert.ok(
								r.out.includes(
									`Error: ${at} is a symbolic link; badi does not follow links inside a project. Nothing was copied into .claude/`,
								),
								r.out,
							);
							assert.doesNotMatch(r.out, /ENOENT|Done!|Update complete/);
							assert.deepEqual(readdirSync(s.outside), []);
							assert.deepEqual(snapshot(s.project), before);
						}
					});
				}
			}
		}
	}
});

describe("several harnesses, one of them refuses", () => {
	const line = (out, label) =>
		out.match(new RegExp(`^${label}: +(.*)$`, "m"))?.[1];

	for (const command of ["init", "update"]) {
		it(`${command} says which one, what is done and what was not started`, {
			skip: !POSIX,
		}, () => {
			const s = sandbox();
			symlinkSync(s.outside, join(s.project, ".cursor"));
			const r = badi(s, command, "--harness", "claude,agents,cursor,gemini");
			assert.equal(r.status, 1, r.out);
			assert.equal(line(r.out, "Refused"), "Cursor");
			assert.match(line(r.out, "Completed"), /^Claude Code, [^,]+$/);
			assert.equal(line(r.out, "Not started"), "Gemini CLI");
			assert.match(r.out, /Error: \.cursor is a symbolic link/);
			assert.doesNotMatch(r.out, /Done!|Update complete/);
			// What the summary says is what is there.
			assert.ok(existsSync(join(s.dot, "settings.json")));
			assert.ok(existsSync(join(s.project, "AGENTS.md")));
			assert.equal(existsSync(join(s.project, "GEMINI.md")), false);
			assert.deepEqual(readdirSync(s.outside), []);
		});
	}

	it("the first one refuses: nothing is completed", { skip: !POSIX }, () => {
		const s = sandbox();
		symlinkSync(s.outside, s.dot);
		const r = badi(s, "init", "--harness", "claude,gemini");
		assert.equal(r.status, 1, r.out);
		assert.equal(line(r.out, "Refused"), "Claude Code");
		assert.equal(line(r.out, "Completed"), "none");
		assert.equal(line(r.out, "Not started"), "Gemini CLI");
	});

	it("update names a harness that ran but stayed incomplete", () => {
		const s = sandbox();
		assert.equal(badi(s, "init", "--harness", "claude,gemini").status, 0);
		writeFileSync(join(s.dot, "settings.json"), "not json");
		const r = badi(s, "update", "--harness", "claude,gemini");
		assert.equal(r.status, 1, r.out);
		assert.equal(line(r.out, "Incomplete"), "Claude Code");
		assert.equal(line(r.out, "Completed"), "Gemini CLI");
		assert.match(r.out, /Update incomplete/);
	});

	it("a single harness gets no summary", { skip: !POSIX }, () => {
		const s = sandbox();
		symlinkSync(s.outside, s.dot);
		const r = badi(s, "init", "--harness", "claude");
		assert.equal(r.status, 1, r.out);
		assert.doesNotMatch(r.out, /Refused:|Completed:/);
	});
});

describe("badi init and update: other entries in the way", () => {
	it("stops when a file is where a directory belongs", () => {
		const s = sandbox();
		mkdirSync(s.dot);
		writeFileSync(join(s.dot, "agents"), "a file");
		const before = snapshot(s.project);
		const r = badi(s, "init", "--yes");
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /\.claude\/agents is not a directory/);
		assert.deepEqual(snapshot(s.project), before);
	});

	it("a dry run reports the linked directory too", { skip: !POSIX }, () => {
		const s = sandbox();
		symlinkSync(s.outside, s.dot);
		const r = badi(s, "init", "--yes", "--dry-run");
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /\.claude is a symbolic link/);
	});

	it("--force overwrites regular files and keeps their number right", () => {
		const s = sandbox();
		assert.equal(badi(s, "init", "--yes").status, 0);
		const agent = join(s.dot, "agents", AGENT);
		writeFileSync(agent, "edited");
		assert.equal(badi(s, "update", "--harness", "claude").status, 0);
		assert.equal(readFileSync(agent, "utf-8"), "edited");
		const r = badi(s, "update", "--harness", "claude", "--force");
		assert.equal(r.status, 0, r.out);
		assert.equal(readFileSync(agent, "utf-8"), shippedAgent);
	});

	it("works when the project itself is reached through a link", {
		skip: !POSIX,
	}, () => {
		const s = sandbox();
		const real = join(s.outside, "checkout");
		renameSync(s.project, real);
		symlinkSync(real, s.project);
		const r = badi(s, "init", "--yes");
		assert.equal(r.status, 0, r.out);
		assert.ok(lstatSync(join(real, ".claude", "agents", AGENT)).isFile());
	});
});
