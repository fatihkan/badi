// Badi skills komutu testleri (v1.17+ opt-in model).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");

function run(args, cwd) {
	return execFileSync("node", [CLI, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 10000,
	});
}

function setupFixture() {
	const dir = mkdtempSync(join(tmpdir(), "badi-skills-test-"));
	const claudeDir = join(dir, ".claude");
	const vault = join(claudeDir, "skills-vault");
	const active = join(claudeDir, "skills");
	mkdirSync(vault, { recursive: true });
	mkdirSync(active, { recursive: true });

	// Sahte 3 skill yarat
	for (const name of ["seo", "marketing", "security"]) {
		const sd = join(vault, name);
		mkdirSync(sd, { recursive: true });
		writeFileSync(
			join(sd, "SKILL.md"),
			`---\nname: ${name}\ndescription: Test skill ${name}\n---\n\nBody.\n`,
		);
	}
	return dir;
}

describe("badi skills", () => {
	let cwd;

	beforeEach(() => {
		cwd = setupFixture();
	});

	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
	});

	it("--help shows usage", () => {
		const out = run(["skills", "--help"], cwd);
		assert.match(out, /Skills Management/);
		assert.match(out, /add/);
		assert.match(out, /clear/);
	});

	it("available lists all skills in the vault", () => {
		const out = run(["skills", "available"], cwd);
		assert.match(out, /seo/);
		assert.match(out, /marketing/);
		assert.match(out, /security/);
		assert.match(out, /Vault \(3 skills\)/);
	});

	it("list shows none when empty", () => {
		const out = run(["skills", "list"], cwd);
		assert.match(out, /Active skills \(0\)/);
		assert.match(out, /none/);
	});

	it("add activates a single skill", () => {
		const out = run(["skills", "add", "seo"], cwd);
		assert.match(out, /\+ seo/);
		assert.ok(existsSync(join(cwd, ".claude", "skills", "seo", "SKILL.md")));
	});

	it("add activates multiple skills", () => {
		run(["skills", "add", "seo", "marketing"], cwd);
		const list = run(["skills", "list"], cwd);
		assert.match(list, /seo/);
		assert.match(list, /marketing/);
		assert.doesNotMatch(list, /security/);
	});

	it("add skips re-adding the same skill", () => {
		run(["skills", "add", "seo"], cwd);
		const out = run(["skills", "add", "seo"], cwd);
		assert.match(out, /already active/);
	});

	it("add throws an error for a nonexistent skill", () => {
		try {
			run(["skills", "add", "nonexistent"], cwd);
			assert.fail("Hata bekleniyor");
		} catch (e) {
			assert.equal(e.status, 1);
			assert.match(e.stderr || e.stdout, /Not found in vault/);
		}
	});

	it("remove removes an active skill", () => {
		run(["skills", "add", "seo", "marketing"], cwd);
		const out = run(["skills", "remove", "seo"], cwd);
		assert.match(out, /- seo/);
		assert.ok(!existsSync(join(cwd, ".claude", "skills", "seo")));
		assert.ok(existsSync(join(cwd, ".claude", "skills", "marketing")));
	});

	it("clear resets all active skills", () => {
		run(["skills", "add", "seo", "marketing", "security"], cwd);
		const out = run(["skills", "clear"], cwd);
		assert.match(out, /3 active skills reset/);
		const list = run(["skills", "list"], cwd);
		assert.match(list, /Active skills \(0\)/);
	});

	it("reset does the same thing as clear", () => {
		run(["skills", "add", "seo"], cwd);
		const out = run(["skills", "reset"], cwd);
		assert.match(out, /1 active skills reset/);
	});

	it("clear leaves a directory with a foreign name and resets the rest", () => {
		run(["skills", "add", "seo", "marketing"], cwd);
		mkdirSync(join(cwd, ".claude", "skills", "my_skill"));
		const out = run(["skills", "clear"], cwd);
		assert.match(out, /2 active skills reset/);
		assert.match(out, /Left in place.*\n.*my_skill/);
		assert.deepEqual(readdirSync(join(cwd, ".claude", "skills")), ["my_skill"]);
	});

	it("clear warns quietly on an empty list", () => {
		const out = run(["skills", "clear"], cwd);
		assert.match(out, /nothing to reset/);
	});

	it("a call without arguments shows the status table (non-TTY)", () => {
		const out = run(["skills"], cwd);
		assert.match(out, /Skills status: 0\/3 active/);
		assert.match(out, /requires a TTY/);
	});

	it("throws an error when the vault is missing", () => {
		// Vault'u sil
		rmSync(join(cwd, ".claude", "skills-vault"), { recursive: true });
		try {
			run(["skills", "available"], cwd);
			assert.fail("Hata bekleniyor");
		} catch (e) {
			assert.equal(e.status, 1);
			assert.match(e.stderr || e.stdout, /skills-vault not found/);
		}
	});
});

// .claude/skills is project content and can be a link in the repository:
// `clear` used to delete every directory behind it.
describe("badi skills and links", {
	skip: process.platform === "win32",
}, () => {
	let cwd;
	let outside;
	beforeEach(() => {
		cwd = setupFixture();
		outside = mkdtempSync(join(tmpdir(), "badi-skills-outside-"));
		for (const name of ["photos", "seo"]) {
			mkdirSync(join(outside, name));
			writeFileSync(join(outside, name, "keep.txt"), "keep");
		}
	});
	afterEach(() => {
		rmSync(cwd, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});
	const intact = () => {
		assert.deepEqual(readdirSync(outside).sort(), ["photos", "seo"]);
		for (const name of ["photos", "seo"]) {
			assert.deepEqual(readdirSync(join(outside, name)), ["keep.txt"]);
		}
	};
	const refused = (args) =>
		assert.throws(
			() =>
				execFileSync("node", [CLI, "skills", ...args], {
					cwd,
					encoding: "utf-8",
					timeout: 10000,
					stdio: "pipe",
				}),
			(e) => e.status === 1 && /is a symbolic link/.test(e.stderr),
		);

	it("a linked .claude/skills is refused by add, remove and clear", () => {
		const active = join(cwd, ".claude", "skills");
		rmSync(active, { recursive: true });
		symlinkSync(outside, active);
		for (const args of [["add", "marketing"], ["remove", "seo"], ["clear"]]) {
			refused(args);
			intact();
		}
	});

	it("a linked .claude/skills is refused by auto-install", () => {
		const active = join(cwd, ".claude", "skills");
		rmSync(active, { recursive: true });
		symlinkSync(outside, active);
		mkdirSync(join(cwd, ".claude", "skills-vault", "design"));
		writeFileSync(
			join(cwd, "package.json"),
			JSON.stringify({ dependencies: { react: "^18" } }),
		);
		refused(["auto-install", "--yes"]);
		intact();
	});

	it("list and available do not show what a linked directory holds", () => {
		for (const [sub, rel] of [
			["list", "skills"],
			["available", "skills-vault"],
		]) {
			const at = join(cwd, ".claude", rel);
			rmSync(at, { recursive: true });
			symlinkSync(outside, at);
			const r = spawnSync("node", [CLI, "skills", sub], {
				cwd,
				encoding: "utf-8",
			});
			assert.equal(r.status, 1);
			assert.match(r.stderr, /is a symbolic link/);
			assert.doesNotMatch(r.stdout + r.stderr, /photos/);
			rmSync(at);
			mkdirSync(at);
		}
	});

	it("auto-install exits 1 when a skill could not be copied", () => {
		const vault = join(cwd, ".claude", "skills-vault");
		mkdirSync(join(vault, "design"));
		symlinkSync(
			join(outside, "seo", "keep.txt"),
			join(vault, "design", "SKILL.md"),
		);
		writeFileSync(
			join(cwd, "package.json"),
			JSON.stringify({ dependencies: { react: "^18" } }),
		);
		refused(["auto-install", "--yes"]);
		assert.deepEqual(readdirSync(join(cwd, ".claude", "skills")), []);
	});

	describe("entries another installer linked", () => {
		const at = (name) => join(cwd, ".claude", "skills", name);
		beforeEach(() => {
			symlinkSync(join(outside, "seo"), at("seo"));
			symlinkSync(join(outside, "photos"), at("photos"));
			symlinkSync(join(outside, "gone"), at("security"));
		});
		const stillThere = () => {
			for (const name of ["seo", "photos", "security"]) {
				assert.ok(lstatSync(at(name)).isSymbolicLink(), name);
			}
			intact();
		};

		it("list, status and available show them as links", () => {
			const list = run(["skills", "list"], cwd);
			assert.match(list, /Active skills \(0\)/);
			assert.match(list, /seo \(link, not managed by badi\)/);
			assert.match(list, /photos \(link, not managed by badi\)/);
			assert.match(list, /security \(dangling link, not managed by badi\)/);
			for (const args of [["skills"], ["skills", "available"]]) {
				const out = run(args, cwd);
				assert.match(out, /\[~\].*seo +\(link, not managed by badi\)/);
				assert.match(out, /\[~\].*security +\(dangling link, not/);
			}
			assert.match(run(["skills"], cwd), /~ photos \(link/);
		});

		it("add leaves them alone and says why", () => {
			const out = run(["skills", "add", "seo", "security"], cwd);
			assert.match(out, /= seo \(exists as a link, .*left alone\)/);
			assert.match(out, /= security \(exists as a dangling link, /);
			assert.doesNotMatch(out, /already active/);
			stillThere();
		});

		it("auto-install leaves them alone as well", () => {
			mkdirSync(join(cwd, ".claude", "skills-vault", "design"));
			symlinkSync(join(outside, "photos"), at("design"));
			writeFileSync(
				join(cwd, "package.json"),
				JSON.stringify({ dependencies: { react: "^18" } }),
			);
			const out = run(["skills", "auto-install", "--yes"], cwd);
			assert.match(out, /~ design \(link, not managed by badi\)/);
			stillThere();
		});

		it("clear says which links it left", () => {
			run(["skills", "add", "marketing"], cwd);
			const out = run(["skills", "clear"], cwd);
			assert.match(out, /1 active skills reset/);
			assert.match(out, /Links left in place:/);
			assert.match(out, /~ seo \(link/);
			assert.match(out, /~ security \(dangling link/);
			assert.ok(!existsSync(at("marketing")));
			stillThere();
		});
	});

	it("remove takes away a linked entry, not what it points to", () => {
		symlinkSync(join(outside, "seo"), join(cwd, ".claude", "skills", "seo"));
		run(["skills", "remove", "seo"], cwd);
		assert.deepEqual(readdirSync(join(cwd, ".claude", "skills")), []);
		intact();
	});

	it("add refuses a skill that holds a link and leaves nothing behind", () => {
		symlinkSync(
			join(outside, "seo", "keep.txt"),
			join(cwd, ".claude", "skills-vault", "seo", "z.txt"),
		);
		refused(["add", "seo"]);
		assert.deepEqual(readdirSync(join(cwd, ".claude", "skills")), []);
	});

	it("add copies subdirectories", () => {
		const sub = join(cwd, ".claude", "skills-vault", "seo", "sub");
		mkdirSync(sub);
		writeFileSync(join(sub, "a.md"), "a");
		run(["skills", "add", "seo"], cwd);
		const copy = join(cwd, ".claude", "skills", "seo");
		assert.equal(readFileSync(join(copy, "sub", "a.md"), "utf-8"), "a");
		assert.deepEqual(readdirSync(copy).sort(), ["SKILL.md", "sub"]);
	});
});

describe("badi skills auto with an entry from an older badi", () => {
	const old = {
		type: "command",
		command: "bash .claude/hooks/skill-router.sh",
	};
	let cwd;
	let file;
	const read = () => JSON.parse(readFileSync(file, "utf-8"));
	beforeEach(() => {
		cwd = setupFixture();
		file = join(cwd, ".claude", "settings.json");
	});
	afterEach(() => rmSync(cwd, { recursive: true, force: true }));

	it("status shows it, on adds no second one, off removes it", () => {
		for (const command of [
			old.command,
			"node .claude/hooks/skill-router.mjs",
		]) {
			const settings = {
				hooks: {
					UserPromptSubmit: [{ matcher: "*", hooks: [{ ...old, command }] }],
				},
			};
			writeFileSync(file, JSON.stringify(settings));
			assert.match(
				run(["skills", "auto", "status"], cwd),
				/ACTIVE[\s\S]*badi update/,
			);
			assert.match(run(["skills", "auto", "on"], cwd), /badi update/);
			assert.deepEqual(read(), settings);
			run(["skills", "auto", "off"], cwd);
			assert.deepEqual(read(), { hooks: {} });
		}
	});

	it("off keeps other hooks of the same group", () => {
		const mine = { type: "command", command: "echo mine" };
		writeFileSync(
			file,
			JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [mine, old] }] } }),
		);
		run(["skills", "auto", "off"], cwd);
		assert.deepEqual(read(), {
			hooks: { UserPromptSubmit: [{ hooks: [mine] }] },
		});
	});

	it("on registers the current command with a timeout in seconds", () => {
		run(["skills", "auto", "on"], cwd);
		const [hook] = read().hooks.UserPromptSubmit[0].hooks;
		assert.equal(
			hook.command,
			'node "$CLAUDE_PROJECT_DIR/.claude/hooks/skill-router.mjs"',
		);
		assert.equal(hook.timeout, 30);
	});
});
