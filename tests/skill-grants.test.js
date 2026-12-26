// `allowed-tools` in a SKILL.md is a grant: Claude Code runs the listed tools
// without asking. badi once shipped wide lists, and an update kept the copies.
// `badi update` narrows a line that is exactly what badi shipped for that
// skill and nothing else; `badi doctor` names every activated skill that
// pre-approves more than reading.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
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
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	checkSkillGrants,
	narrowSkillGrants,
	OLD_GRANTS,
} from "../lib/harnesses/_skill-grants.js";
import claude from "../lib/harnesses/claude.js";
import qwen from "../lib/harnesses/qwen.js";

const PKG_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const CLI = join(PKG_ROOT, "bin", "badi.js");
const SRC = join(PKG_ROOT, ".claude");
const POSIX = process.platform !== "win32";
const LINKS = { skip: !POSIX && "symbolic links need a privilege on Windows" };
const NOW = "allowed-tools: Read Grep Glob";
const WIDE = "allowed-tools: Read Write Edit Bash Grep";

const boxes = [];
after(() => {
	for (const box of boxes) rmSync(box, { recursive: true, force: true });
});
function mkTmp() {
	const box = mkdtempSync(join(tmpdir(), "badi-grants-"));
	boxes.push(box);
	return box;
}

const place = (root, dir, name) => join(root, ".claude", dir, name, "SKILL.md");
function put(root, dir, name, text) {
	const file = place(root, dir, name);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
}
const skill = (line, eol = "\n") =>
	["---", "name: x", line, "license: MIT", "---", "", "Body: Bash", ""].join(
		eol,
	);
const narrow = (root, opts) => narrowSkillGrants({ root, src: SRC, ...opts });

describe("the table of lists badi shipped", () => {
	const names = Object.values(OLD_GRANTS).flat();

	it("names each skill once, and the package ships reading only for all", () => {
		assert.equal(new Set(names).size, names.length);
		for (const name of names) {
			const text = readFileSync(
				join(SRC, "skills-vault", name, "SKILL.md"),
				"utf-8",
			);
			assert.ok(text.split("\n").includes(NOW), name);
		}
	});

	it("matches the last release that shipped them", (t) => {
		const git = (...args) =>
			execFileSync("git", args, {
				cwd: PKG_ROOT,
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
			});
		try {
			git("rev-parse", "--verify", "v1.38.1^{commit}");
		} catch {
			t.skip("the release tags are not in this checkout");
			return;
		}
		const lines = git(
			"grep",
			"-E",
			"^allowed-tools:",
			"v1.38.1",
			"--",
			".claude/skills-vault",
		);
		const shipped = {};
		for (const row of lines.trim().split("\n")) {
			const [, name, line] =
				/skills-vault\/([^/]+)\/SKILL\.md:(.*)$/.exec(row) ?? [];
			if (line === NOW) continue;
			shipped[line] ??= [];
			shipped[line].push(name);
		}
		const sorted = (table) =>
			Object.fromEntries(
				Object.entries(table)
					.map(([line, list]) => [line, [...list].sort()])
					.sort(([a], [b]) => (a < b ? -1 : 1)),
			);
		assert.deepEqual(sorted(shipped), sorted(OLD_GRANTS));
	});
});

describe("narrowSkillGrants", () => {
	it("replaces every line badi shipped, in the vault and among active skills", () => {
		const root = mkTmp();
		const files = [];
		for (const [line, names] of Object.entries(OLD_GRANTS)) {
			for (const name of names) {
				for (const dir of ["skills-vault", "skills"]) {
					files.push(put(root, dir, name, skill(line)));
				}
			}
		}
		const r = narrow(root);
		assert.equal(r.changes.length, files.length);
		assert.equal(r.error, null);
		assert.deepEqual(r.warnings, []);
		for (const f of files) assert.equal(readFileSync(f, "utf-8"), skill(NOW));

		// A second run has nothing left to do.
		assert.deepEqual(narrow(root).changes, []);
	});

	it("keeps every other byte: CRLF, spaces, bytes that are no UTF-8, the mode", () => {
		const root = mkTmp();
		const file = place(root, "skills", "seo");
		const text = (line) =>
			Buffer.concat([
				Buffer.from(skill(line, "\r\n")),
				Buffer.from([0xff, 0xfe, 0x00, 0x80]),
				Buffer.from(`\n${WIDE}\nno newline at the end`),
			]);
		put(root, "skills", "seo", text(`${WIDE}  `));
		const mode = lstatSync(file).mode;
		assert.equal(narrow(root).changes.length, 1);
		assert.deepEqual(readFileSync(file), text(NOW));
		assert.equal(lstatSync(file).mode, mode);
	});

	it("a dry run lists the same files and writes nothing", () => {
		const root = mkTmp();
		const file = put(root, "skills", "seo", skill(WIDE));
		const dry = narrow(root, { dryRun: true });
		assert.equal(readFileSync(file, "utf-8"), skill(WIDE));
		assert.deepEqual(dry.changes, [
			{ file: ".claude/skills/seo/SKILL.md", from: WIDE, to: NOW },
		]);
		assert.deepEqual(narrow(root).changes, dry.changes);
	});

	for (const [what, text] of Object.entries({
		"a customised list": skill("allowed-tools: Read Write Edit Bash Grep Glob"),
		"another order": skill("allowed-tools: Bash Read Write Edit Grep"),
		"a scoped rule": skill("allowed-tools: Read Bash(git status *)"),
		"a list shipped for another skill": skill(
			"allowed-tools: Read Write Edit Grep",
		),
		"other spacing": skill("allowed-tools:  Read Write Edit Bash Grep"),
		"a value that goes on below": skill(`${WIDE}\n  WebFetch`),
		"the key twice": skill(`${WIDE}\nallowed-tools: Read`),
		"a nested key": skill(`metadata:\n  ${WIDE}`),
		"the line in the body": `---\nname: x\n---\n${WIDE}\n`,
		"front matter that never ends": `---\n${WIDE}\n`,
		"no front matter": `${WIDE}\n`,
		"an empty file": "",
	})) {
		it(`leaves ${what} alone`, () => {
			const root = mkTmp();
			const file = put(root, "skills", "seo", text);
			assert.deepEqual(narrow(root), {
				changes: [],
				links: [],
				warnings: [],
				error: null,
			});
			assert.equal(readFileSync(file, "utf-8"), text);
		});
	}

	it("leaves a skill alone that badi never shipped", () => {
		const root = mkTmp();
		put(root, "skills", "my-own", skill(WIDE));
		assert.deepEqual(narrow(root).changes, []);
	});

	it("does not read or write through a link", LINKS, () => {
		const root = mkTmp();
		const outside = mkTmp();
		const theirs = join(outside, "SKILL.md");
		writeFileSync(theirs, skill(WIDE));
		mkdirSync(join(root, ".claude", "skills", "sales"), { recursive: true });
		symlinkSync(outside, join(root, ".claude", "skills", "seo"));
		symlinkSync(theirs, place(root, "skills", "sales"));
		const r = narrow(root);
		assert.deepEqual(r.changes, []);
		assert.deepEqual(r.links, [".claude/skills/seo"]);
		assert.equal(r.warnings.length, 1);
		assert.match(r.warnings[0], /sales\/SKILL\.md is a symbolic link/);
		assert.equal(readFileSync(theirs, "utf-8"), skill(WIDE));
	});

	it("says when a file could not be written", {
		skip: !POSIX || process.getuid() === 0,
	}, () => {
		const root = mkTmp();
		const file = put(root, "skills", "seo", skill(WIDE));
		execFileSync("chmod", ["555", dirname(file)]);
		try {
			const r = narrow(root);
			assert.deepEqual(r.changes, []);
			assert.match(r.error, /skills\/seo\/SKILL\.md cannot be written/);
		} finally {
			execFileSync("chmod", ["755", dirname(file)]);
		}
	});
});

for (const harness of [claude, qwen]) {
	describe(`${harness.id}: update narrows installed skills`, () => {
		for (const force of [false, true]) {
			it(force ? "with --force" : "by default", () => {
				const root = mkTmp();
				harness.install({ target: root, src: SRC });
				const vault = put(root, "skills-vault", "seo", skill(WIDE));
				const active = put(root, "skills", "seo", skill(WIDE));
				const own = put(root, "skills", "sales", skill(`${WIDE} Task`));

				harness.update({ target: root, src: SRC, force });

				assert.ok(readFileSync(vault, "utf-8").includes(NOW));
				// Forced or not, an activated copy keeps the user's other edits.
				assert.equal(readFileSync(active, "utf-8"), skill(NOW));
				assert.equal(readFileSync(own, "utf-8"), skill(`${WIDE} Task`));
				const again = harness.update({ target: root, src: SRC, force });
				assert.deepEqual(again.skillGrants.changes, []);
			});
		}
	});
}

describe("badi doctor on activated skills", () => {
	const check = (root) => checkSkillGrants(root);

	it("passes on reading only, on no list and on no skills at all", () => {
		const root = mkTmp();
		assert.equal(check(root), true);
		put(root, "skills", "seo", skill(NOW));
		put(root, "skills", "sales", skill("allowed-tools: [Read, Grep(src/**)]"));
		put(root, "skills", "own", "# no front matter\nallowed-tools: Bash\n");
		// Not loaded, so not a grant.
		put(root, "skills-vault", "design", skill(WIDE));
		assert.equal(check(root), true);
	});

	it("points at badi update for a list badi shipped", () => {
		const root = mkTmp();
		put(root, "skills", "seo", skill(WIDE));
		const r = check(root);
		assert.equal(r.status, "warn");
		assert.ok(r.detail.includes("seo: Write, Edit, Bash"));
		assert.match(r.detail.join("\n"), /fix: badi update/);
		assert.doesNotMatch(r.detail.join("\n"), /by hand/);
	});

	for (const [what, text, tools] of [
		["a customised line", skill(`${WIDE} Task`), "Write, Edit, Bash, Task"],
		[
			"a broad tool next to a scoped rule",
			skill("allowed-tools: Bash(git *) Write"),
			"Write",
		],
		["a scope of wildcards", skill("allowed-tools: Bash(*)"), "Bash(*)"],
		[
			"any domain",
			skill("allowed-tools: WebFetch(domain:*)"),
			"WebFetch(domain:*)",
		],
		["an unknown tool", skill("allowed-tools: Foo(git x)"), "Foo(git x)"],
		["a tool of an MCP server", skill("allowed-tools: mcp__x__y"), "mcp__x__y"],
		["a flow list", skill('allowed-tools: ["Read", "Bash"]'), "Bash"],
		["a block list", skill("allowed-tools:\n  - Read\n- Bash"), "Bash"],
		["a folded value", skill("allowed-tools: >-\n  Read\n  Bash"), "Bash"],
		["a value that goes on", skill(`${NOW}\n  WebFetch`), "WebFetch"],
		["the key twice", skill(`${NOW}\nallowed-tools: Write`), "Write"],
		["a byte order mark", `\uFEFF${skill("allowed-tools: Bash")}`, "Bash"],
	]) {
		it(`sees ${what} and asks to edit it by hand`, () => {
			const root = mkTmp();
			put(root, "skills", "seo", text);
			const r = check(root);
			assert.equal(r.status, "warn");
			assert.ok(r.detail.includes(`seo: ${tools}`), r.detail.join("\n"));
			assert.match(r.detail.join("\n"), /edit the allowed-tools line/);
			assert.doesNotMatch(r.detail.join("\n"), /fix: badi update/);
		});
	}

	it("does not print control characters, and shortens a long list", () => {
		const root = mkTmp();
		put(
			root,
			"skills",
			"seo",
			skill(`allowed-tools: \u001b[31mBash ${"Tool".repeat(500)}`),
		);
		for (let i = 0; i < 30; i++) put(root, "skills", `own-${i}`, skill(WIDE));
		const { detail } = check(root);
		const text = detail.join("\n");
		assert.ok(!text.includes("\u001b"));
		assert.ok(detail.every((l) => l.length < 260));
		assert.ok(detail.length < 30);
		assert.match(text, /and 11 more like these/);
	});

	it("does not warn about scoped rules", () => {
		const root = mkTmp();
		const line =
			"allowed-tools: Read, Bash(git status *), Edit(src/**), WebFetch(domain:example.com)";
		put(root, "skills", "own", skill(line));
		assert.equal(check(root), true);
	});

	it("names linked skills in one line, which is no warning", LINKS, () => {
		const root = mkTmp();
		const outside = mkTmp();
		writeFileSync(join(outside, "SKILL.md"), skill(WIDE));
		mkdirSync(join(root, ".claude", "skills"), { recursive: true });
		for (const name of ["a", "b"]) {
			symlinkSync(outside, join(root, ".claude", "skills", name));
		}
		const r = check(root);
		assert.equal(r.status, "pass");
		assert.equal(r.detail.length, 1);
		assert.match(r.detail[0], /not checked \(symbolic links\): a, b$/);
		// The doctor counts it as passed and still prints the line.
		const c = claude
			.doctor({ target: root, src: SRC })
			.checks.find((x) => x.label.startsWith("Active skills hold"));
		assert.deepEqual([c.status, c.detail], ["pass", r.detail]);
	});

	it("says which skill it could not look into", LINKS, () => {
		const root = mkTmp();
		mkdirSync(join(root, ".claude", "skills", "own"), { recursive: true });
		symlinkSync(
			join(mkTmp(), "x"),
			join(root, ".claude", "skills", "own", "SKILL.md"),
		);
		const r = check(root);
		assert.equal(r.status, "warn");
		assert.match(
			r.detail[0],
			/not checked: .*own\/SKILL\.md is a symbolic link/,
		);
	});
});

describe("the command line", () => {
	function badi(root, home, ...args) {
		const res = spawnSync(process.execPath, [CLI, ...args], {
			cwd: root,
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
		return { status: res.status, out: `${res.stdout}${res.stderr}` };
	}

	it("update names the files, doctor warns before and not after", () => {
		const root = mkTmp();
		const home = mkTmp();
		claude.install({ target: root, src: SRC });
		const file = put(root, "skills", "seo", skill(WIDE));
		const line =
			".claude/skills/seo/SKILL.md: allowed-tools: Read Write Edit Bash Grep -> Read Grep Glob";

		const before = badi(root, home, "doctor", "--harness", "claude");
		assert.equal(before.status, 0, before.out);
		assert.match(before.out, /!! {2}Active skills hold no broad tool grants/);

		const dry = badi(root, home, "update", "--harness", "claude", "--dry-run");
		assert.equal(dry.status, 0, dry.out);
		assert.ok(dry.out.includes(line), dry.out);
		assert.match(dry.out, /1 skill files would no longer pre-approve/);
		// What the field means has to be read before the list, not after it.
		const told = dry.out.indexOf("lists what Claude Code runs without asking");
		assert.ok(told > 0 && told < dry.out.indexOf(line), dry.out);
		assert.equal(readFileSync(file, "utf-8"), skill(WIDE));

		const real = badi(root, home, "update", "--harness", "claude");
		assert.equal(real.status, 0, real.out);
		assert.ok(real.out.includes(line), real.out);
		assert.doesNotMatch(real.out, /No new files added/);
		assert.equal(readFileSync(file, "utf-8"), skill(NOW));
		assert.deepEqual(readdirSync(dirname(file)), ["SKILL.md"]);

		const after = badi(root, home, "doctor", "--harness", "claude");
		assert.match(after.out, /OK {2}Active skills hold no broad tool grants/);
	});
});
