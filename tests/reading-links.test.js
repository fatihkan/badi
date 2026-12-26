// Commands that list or read a project, run in a project that ships symbolic
// links. Rule: the command names the link, and nothing of what is behind it,
// neither a file name nor a line of text, reaches the output.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const skip = process.platform === "win32" && "needs symlinks";
const TMP = mkdtempSync(join(tmpdir(), "badi-reading-links-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
let seq = 0;

function put(dir, files) {
	for (const [rel, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), content);
	}
}

// `links`: project path -> path below the target directory, which lies outside
// the project or, with `inside`, in it.
function sandbox({ files = {}, links = {}, target = {}, inside = false }) {
	const base = join(TMP, String(++seq));
	const project = join(base, "project");
	const behind = inside ? join(project, "elsewhere") : join(base, "outside");
	mkdirSync(project, { recursive: true });
	mkdirSync(behind, { recursive: true });
	put(project, files);
	put(behind, target);
	for (const [rel, to] of Object.entries(links)) {
		mkdirSync(dirname(join(project, rel)), { recursive: true });
		symlinkSync(join(behind, to), join(project, rel));
	}
	return { base, project };
}

function badi({ base, project }, args) {
	const r = spawnSync(process.execPath, [CLI, ...args], {
		cwd: project,
		encoding: "utf-8",
		timeout: 30000,
		input: "",
		env: {
			...process.env,
			HOME: base,
			USERPROFILE: base,
			XDG_CONFIG_HOME: join(base, "xdg"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}`, err: r.stderr };
}

const WS = ".claude/workspace";
// More than five placeholders: a pending draft for `content start`.
const NOTE = `MARK needle\n${"[MARK a] ".repeat(8)}\n`;
const PLUGIN = JSON.stringify({ name: "MARK", version: "1.0.0" });

// [link, what is behind it, commands]: the command stops.
const REFUSED = [
	[
		".claude/plugins",
		{ "d/MARKplug/badi-plugin.json": PLUGIN },
		[
			["plugin", "list"],
			["plugin", "show", "MARKplug"],
			["plugin", "doctor"],
			["plugin", "graph"],
		],
	],
	[
		".claude/plugins/p",
		{ "d/badi-plugin.json": PLUGIN },
		[["plugin", "show", "p"]],
	],
	[
		".claude/commands",
		{ "d/MARK.md": "x" },
		[["commands", "list"]],
		{ ".claude/commands-vault/a.md": "x" },
	],
	[
		".claude/commands-vault",
		{ "d/MARK.md": "x" },
		[["commands"], ["commands", "available"], ["commands", "route", "MARK"]],
	],
	[
		WS,
		{ "d/icerikler/MARK-needle.md": NOTE, "d/sablonlar/MARK.md": NOTE },
		[
			["content", "list"],
			["content", "start"],
			["content", "status"],
			["content", "close"],
			["content", "search", "needle"],
			["content", "open", "needle", "--cat"],
			["content", "template", "list"],
			["content", "post", "MARK needle"],
			["content", "perf"],
		],
	],
	[
		`${WS}/icerikler`,
		{ "d/MARK-needle.md": NOTE },
		[
			["content", "list"],
			["content", "start"],
			["content", "status"],
			["content", "close"],
			["content", "search", "needle"],
			["content", "open", "needle", "--cat"],
		],
	],
	[`${WS}/sablonlar`, { "d/MARK.md": NOTE }, [["content", "template", "list"]]],
	[
		`${WS}/performans.jsonl`,
		{ d: '{"platform":"MARK","file":"MARK"}\n' },
		[["content", "perf", "list"]],
	],
	[
		".claude",
		{ "d/MARK.md": "# MARK", "d/agents/MARK.md": "MARK" },
		[
			["kb", "orphans"],
			["kb", "stats"],
			["kb", "backlinks", "MARK.md"],
			["kb", "graph", "--out", "g.html"],
			["ai", "token"],
			["commands", "list"],
		],
	],
	["docs", { "d/MARK.md": "# MARK" }, [["kb", "orphans", "--target", "docs"]]],
	["dist", { "d/MARK.js": "x" }, [["dev", "bundle"]], { "package.json": "{}" }],
	[
		"package.json",
		{ d: "MARK" },
		[
			["dev", "bundle"],
			["publish", "check"],
		],
	],
	["Dockerfile", { d: "EXPOSE 80" }, [["dev", "docker-lint"]]],
	[".env.example", { d: "MARK=1\n" }, [["dev", "env-check"]]],
	[
		".env",
		{ d: "MARK=changeme\n" },
		[["dev", "env-check"]],
		{ ".env.example": "A=1\n" },
	],
];

// The command goes on without what is behind the link, and says so.
const NAMED = [
	[
		".claude/plugins/p/badi-plugin.json",
		{ d: PLUGIN },
		[
			["plugin", "list"],
			["plugin", "graph"],
		],
	],
	[
		".claude/plugins/p",
		{ "d/badi-plugin.json": PLUGIN },
		[
			["plugin", "list"],
			["plugin", "graph"],
		],
	],
	[
		`${WS}/icerikler/a-needle.md`,
		{ d: NOTE },
		[
			["content", "list"],
			["content", "start"],
			["content", "status"],
			["content", "close"],
			["content", "search", "needle"],
			["content", "open", "needle", "--cat"],
		],
	],
	[
		`${WS}/marka-sesi.md`,
		{ d: NOTE },
		[
			["content", "list"],
			["content", "search", "needle"],
			["content", "open", "marka", "--cat"],
		],
		{ [`${WS}/icerikler/other.md`]: "text" },
	],
	[
		".claude/commands",
		{ "d/MARK.md": "short" },
		[
			["ai", "token"],
			["ai", "prompt-test"],
		],
	],
	[".claude/commands/a.md", { d: "MARK" }, [["ai", "prompt-test"]]],
	[".claude/memory.md", { d: "MARK\n" }, [["ai", "memory-diff"]]],
	[
		"CLAUDE.md",
		{ d: "MARK\n" },
		[["ai", "token"]],
		{ ".claude/agents/a.md": "x" },
	],
];

describe("nothing is read or listed through a link", { skip }, () => {
	for (const [table, stops] of [
		[REFUSED, true],
		[NAMED, false],
	]) {
		for (const [link, target, commands, files = {}] of table) {
			for (const args of commands) {
				it(`${args.join(" ")}: ${link}`, () => {
					for (const inside of [false, true]) {
						const s = sandbox({
							files,
							target,
							inside,
							links: { [link]: "d" },
						});
						const r = badi(s, args);
						assert.equal(r.status, stops ? 1 : 0, r.out);
						assert.ok(r.out.includes(`${link} is a symbolic link`), r.out);
						// What the user typed may be repeated, a name from behind may not.
						const typed = args.join(" ").includes("MARK");
						if (!typed) assert.doesNotMatch(r.out, /MARK/);
						assert.doesNotMatch(r.out, /MARK a|MARK-needle|MARK v1/);
					}
				});
			}
		}
	}

	it("plugin doctor counts a plugin it could not read as an issue", () => {
		const files = { ".claude/plugins/ok/badi-plugin.json": PLUGIN };
		for (const [link, to] of [
			[".claude/plugins/p", "d"],
			[".claude/plugins/p/badi-plugin.json", "d/f"],
		]) {
			const s = sandbox({
				files,
				target: { "d/f": "{}" },
				links: { [link]: to },
			});
			const r = badi(s, ["plugin", "doctor"]);
			assert.equal(r.status, 1, r.out);
			assert.ok(r.out.includes(`${link} is a symbolic link`), r.out);
		}
	});

	it("kb names the links below .claude it did not follow", () => {
		const target = { "d/MARK.md": "# MARK" };
		const s = sandbox({
			files: { ".claude/a.md": "# a" },
			target,
			links: { [WS]: "d" },
		});
		for (const sub of ["orphans", "stats"]) {
			const r = badi(s, ["kb", sub]);
			assert.equal(r.status, 0, r.out);
			assert.match(
				r.out,
				/Not followed \(symbolic links\): \.claude\/workspace$/m,
			);
			assert.doesNotMatch(r.out, /MARK/);
		}
		const links = Object.fromEntries(
			[1, 2, 3, 4, 5, 6, 7].map((n) => [`.claude/l${n}`, "d"]),
		);
		const many = badi(sandbox({ target, links }), ["kb", "stats"]);
		assert.match(many.out, /\.claude\/l5 and 2 more/);
	});

	it("kb --target outside the project may be a link of the user's", () => {
		const s = sandbox({});
		put(s.base, { "notes/one.md": "# one" });
		symlinkSync(join(s.base, "notes"), join(s.base, "alias"));
		const r = badi(s, ["kb", "orphans", "--target", "../alias"]);
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /- one\.md/);
	});

	it("dev bundle leaves out links inside the build output", () => {
		const s = sandbox({
			files: { "package.json": "{}", "dist/js/app.js": "x".repeat(2048) },
			target: { "MARK.js": "x".repeat(5000000) },
			links: { "dist/linked.js": "MARK.js" },
		});
		const r = badi(s, ["dev", "bundle"]);
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /Total: 0\.00 MB/);
		assert.match(r.out, /2\.0 KB {2}dist\/js\/app\.js/);
		assert.doesNotMatch(r.out, /linked\.js/);
	});

	it("release check fails the checks whose file is a link", () => {
		for (const [link, dir] of [
			["CHANGELOG.md", false],
			["README.md", false],
			["SECURITY.md", false],
			["dist/scoop/badi.json", false],
			["dist/homebrew/badi.rb", false],
			[".claude/agents", true],
		]) {
			const files = {
				"package.json": '{"name":"p","version":"1.0.0"}',
				".claude-plugin/plugin.json": "{}",
				"CHANGELOG.md": "[1.0.0]",
				"README.md": "x",
			};
			delete files[link];
			const s = sandbox({
				files,
				target: dir ? { "d/MARK.md": "x" } : { d: 'url "MARK"' },
				links: { [link]: "d" },
			});
			const args = ["release", "check", "--skip-test", "--skip-lint"];
			const r = badi(s, args);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, /Result:/); // the other checks ran
			assert.ok(r.out.includes(`XX  ${link} is a symbolic link`), r.out);
			assert.doesNotMatch(r.out, /MARK/);
		}
	});

	it("publish and sync-manifest do not list linked component directories", () => {
		const s = sandbox({
			files: {
				"package.json": '{"name":"p","version":"1.0.0"}',
				".claude-plugin/plugin.json": "{}",
			},
			target: { "d/MARK.md": "x" },
			links: { ".claude/agents": "d" },
		});
		for (const args of [
			["publish", "--dry-run", "--skip-changelog"],
			["release", "sync-manifest", "--dry-run"],
		]) {
			const r = badi(s, args);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, /\.claude\/agents is a symbolic link/);
		}
	});

	it("badi list names linked skills and plugins like badi skills list", () => {
		const s = sandbox({
			files: { ".claude/skills/own/SKILL.md": "x" },
			target: { "d/MARK.md": "x" },
			links: {
				".claude/skills/seo": "d",
				".claude/skills/lost": "gone",
				".claude/plugins/dev": "d",
			},
		});
		const r = badi(s, ["list"]);
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /Skill Categories \(1 categories/);
		assert.match(r.out, /~ seo \(link, not managed by badi\)/);
		assert.match(r.out, /~ lost \(dangling link, not managed by badi\)/);
		assert.match(r.out, /~ dev \(link, not managed by badi\)/);
		assert.doesNotMatch(r.out, /MARK/);
		const skills = badi(s, ["list", "--skills"]);
		assert.match(skills.out, /~ seo \(link, not managed by badi\)/);
	});
});

describe("the same commands without links", () => {
	it("kb says which file it could not read", () => {
		const big = `[[t]]\n${"x".repeat(10 * 1024 * 1024)}`;
		const s = sandbox({
			files: { [`${WS}/big.md`]: big, ".claude/t.md": "# t" },
		});
		for (const sub of ["orphans", "stats", "graph"]) {
			const r = badi(s, ["kb", sub]);
			assert.equal(r.status, 0, r.err);
			assert.equal(r.err, "! workspace/big.md is larger than 10485760 bytes\n");
		}
	});

	it("content, plugins and commands are listed and read", () => {
		const s = sandbox({
			files: {
				[`${WS}/icerikler/one-needle.md`]: NOTE,
				[`${WS}/marka-sesi.md`]: "voice needle",
				[`${WS}/sablonlar/t.md`]: "---\nname: tee\n---\n",
				".claude/plugins/p/badi-plugin.json": PLUGIN,
				".claude/plugins/bare/x": "",
				".claude/commands-vault/a.md": "x",
				".claude/commands-vault/a-b.md": "x",
			},
		});
		for (const [args, expected] of [
			[["content", "list"], /one-needle\.md[\s\S]*Total: 2 files/],
			[["content", "start"], /loaded[\s\S]*one-needle\.md/],
			[["content", "status"], /Total: +1[\s\S]*Brand Voice: YES/],
			[["content", "close"], /DRAFT \(1\)[\s\S]*one-needle\.md/],
			[["content", "search", "needle"], /one-needle\.md[\s\S]*marka-sesi\.md/],
			[["content", "open", "one", "--cat"], /MARK needle/],
			[["content", "template", "list"], /tee/],
			[["plugin", "list"], /\(2\)[\s\S]*\+ bare[\s\S]*\+ MARK v1\.0\.0/],
			[["plugin", "show", "p"], /Plugin: MARK/],
			[["commands", "available"], /\] +a\n[\s\S]*\] +a-b\n/],
		]) {
			const r = badi(s, args);
			assert.equal(r.status, 0, r.out);
			assert.match(r.out, expected, args.join(" "));
		}
	});
});
