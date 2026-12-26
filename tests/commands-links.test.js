// Commands that write into a project, run in a project that ships symbolic
// links. git stores links, so a clone, a pull or a merged pull request can put
// one at any of these places. Rule: the command says which path is a link and
// stops, and nothing outside the project is created, changed or deleted.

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
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getDateString } from "../lib/icerik-helpers.js";

const PKG_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const CLI = join(PKG_ROOT, "bin", "badi.js");
const POSIX = process.platform !== "win32";

const boxes = [];
after(() => {
	for (const box of boxes) rmSync(box, { recursive: true, force: true });
});

// { "path": "content" } below dir.
function put(dir, files) {
	for (const [rel, content] of Object.entries(files)) {
		const file = join(dir, rel);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, content);
	}
}

function sandbox({ project = {}, outside = {}, links = {} } = {}) {
	const box = mkdtempSync(join(tmpdir(), "badi-cmd-links-"));
	boxes.push(box);
	const s = {
		home: join(box, "home"),
		project: join(box, "project"),
		outside: join(box, "outside"),
	};
	for (const dir of Object.values(s)) mkdirSync(dir);
	put(s.project, project);
	put(s.outside, outside);
	for (const [rel, target] of Object.entries(links)) {
		const at = join(s.project, rel);
		mkdirSync(dirname(at), { recursive: true });
		symlinkSync(join(s.outside, target), at);
	}
	return s;
}

function badi(s, args, { env = {}, cli = CLI, node = [] } = {}) {
	const res = spawnSync(process.execPath, [...node, cli, ...args], {
		cwd: s.project,
		encoding: "utf-8",
		timeout: 60000,
		input: "",
		env: {
			...process.env,
			HOME: s.home,
			USERPROFILE: s.home,
			XDG_CONFIG_HOME: join(s.home, "xdg"),
			BADI_STATE_HOME: join(s.home, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
			...env,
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
			} else if (e.isSymbolicLink()) out[rel] = `-> ${readlinkSync(p)}`;
			else out[rel] = readFileSync(p, "utf-8");
		}
	};
	walk(dir);
	return out;
}

const WS = ".claude/workspace";
const today = getDateString();
const git = (s, ...args) => {
	const r = spawnSync(
		"git",
		[
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.invalid",
			"-c",
			"commit.gpgsign=false",
			"-c",
			"core.hooksPath=/dev/null",
			...args,
		],
		{ cwd: s.project, encoding: "utf-8" },
	);
	assert.equal(r.status, 0, r.stderr);
};
const commits = (s) => {
	git(s, "init", "-q");
	git(s, "commit", "-q", "--allow-empty", "-m", "feat: first");
	git(s, "commit", "-q", "--allow-empty", "-m", "feat: from the repository");
};

// [what, link path, setup, command]. `links` maps a project path to a path
// below the outside directory; a missing one is a dangling link.
const REFUSED = [
	[
		"commands migrate: linked vault",
		".claude/commands-vault",
		{ project: { ".claude/commands/x.md": "repo" }, outside: { "d/k": "" } },
		"d",
		["commands", "migrate"],
	],
	[
		"commands migrate: linked commands directory",
		".claude/commands",
		{ outside: { "d/x.md": "mine" } },
		"d",
		["commands", "migrate"],
	],
	[
		"commands migrate: dangling link in the vault",
		".claude/commands-vault/x.md",
		{ project: { ".claude/commands/x.md": "repo" } },
		"gone",
		["commands", "migrate"],
	],
	[
		"commands profile: linked commands directory",
		".claude/commands",
		{
			project: { ".claude/commands-vault/start.md": "repo" },
			outside: { "d/seo.md": "mine" },
		},
		"d",
		["commands", "profile", "core", "--yes"],
	],
	[
		"commands profile: linked state file",
		".claude/commands.profile.json",
		{
			project: {
				".claude/commands-vault/start.md": "repo",
				".claude/commands/seo.md": "repo",
			},
			outside: { state: "mine" },
		},
		"state",
		["commands", "profile", "core", "--yes"],
	],
	[
		"agent create: linked watchers directory",
		".claude/watchers",
		{ outside: { "d/k": "" } },
		"d",
		["agent", "create", "newone"],
	],
	[
		"agent create: dangling link at the file",
		".claude/watchers/newone.md",
		{},
		"gone",
		["agent", "create", "newone"],
	],
	[
		"agent remove: linked watchers directory",
		".claude/watchers",
		{ outside: { "d/notes.md": "mine" } },
		"d",
		["agent", "remove", "notes"],
	],
	[
		"outputstyle add: linked file",
		".claude/output-styles/terse.md",
		{ outside: { f: "mine" } },
		"f",
		["outputstyle", "add", "terse"],
	],
	[
		"outputstyle clear: linked directory",
		".claude/output-styles",
		{ outside: { "d/a.md": "mine" } },
		"d",
		["outputstyle", "clear"],
	],
	[
		"outputstyle remove: linked .claude",
		".claude",
		{ outside: { "d/output-styles/a.md": "mine" } },
		"d",
		["outputstyle", "remove", "a"],
	],
	[
		"kb graph: linked output file",
		`${WS}/knowledge-graph.html`,
		{ project: { ".claude/memory.md": "# m" }, outside: { f: "mine" } },
		"f",
		["kb", "graph"],
	],
	[
		"kb graph --out: linked file inside the project",
		"graph.html",
		{ project: { ".claude/memory.md": "# m" }, outside: { f: "mine" } },
		"f",
		["kb", "graph", "--out", "graph.html"],
	],
	[
		"security init --ci: dangling link",
		".github/workflows/security-review.yml",
		{},
		"gone",
		["security", "init", "--ci"],
	],
	[
		"security init --ci --force: linked file",
		".github/workflows/security-review.yml",
		{ outside: { f: "mine" } },
		"f",
		["security", "init", "--ci", "--force"],
	],
	[
		"security init --ci: linked directory",
		".github",
		{ outside: { "d/k": "" } },
		"d",
		["security", "init", "--ci"],
	],
	[
		"content post: linked directory",
		`${WS}/icerikler`,
		{ outside: { "d/k": "" } },
		"d",
		["content", "post", "a topic"],
	],
	[
		"content post: dangling link at the file",
		`${WS}/icerikler/${today}-a-topic.md`,
		{},
		"gone",
		["content", "post", "a topic", "--force"],
	],
	[
		"content post --template: linked template",
		`${WS}/sablonlar/t.md`,
		{ outside: { f: "private" } },
		"f",
		["content", "post", "a topic", "--template", "t"],
	],
	[
		"content brand: dangling link",
		`${WS}/marka-sesi.md`,
		{},
		"gone",
		["content", "brand"],
	],
	[
		"content template create: linked directory",
		`${WS}/sablonlar`,
		{ outside: { "d/k": "" } },
		"d",
		["content", "template", "create", "abc"],
	],
	[
		"content template delete: linked directory",
		`${WS}/sablonlar`,
		{ outside: { "d/abc.md": "mine" } },
		"d",
		["content", "template", "delete", "abc"],
	],
	[
		"content perf add: linked file",
		`${WS}/performans.jsonl`,
		{ outside: { f: "mine\n" } },
		"f",
		["content", "perf", "add", "--file", "a.md", "--platform", "x"],
	],
	[
		"content release-notes: linked workspace",
		WS,
		{ outside: { "d/k": "" } },
		"d",
		["content", "release-notes"],
	],
	[
		"gh sync: linked task board",
		`${WS}/TaskBoard.md`,
		{ outside: { f: "# Task Board\n" } },
		"f",
		["gh", "sync"],
		// Nothing on PATH: the refusal comes before gh is asked.
		{ env: { PATH: "/nonexistent" } },
	],
	[
		"mobile version bump: linked package.json",
		"package.json",
		{
			project: { "pubspec.yaml": "version: 1.0.0\n" },
			outside: { f: '{"version":"1.0.0"}' },
		},
		"f",
		["mobile", "version", "bump", "patch"],
	],
	[
		"mobile version bump: linked pubspec.yaml",
		"pubspec.yaml",
		{
			project: { "package.json": '{"version":"1.0.0"}' },
			outside: { f: "version: 1.0.0\n" },
		},
		"f",
		["mobile", "version", "bump", "patch"],
	],
	[
		"mobile version bump: linked build.gradle",
		"android/app/build.gradle",
		{ outside: { f: 'versionName "1.0.0"\n' } },
		"f",
		["mobile", "version", "bump", "patch"],
	],
	[
		"mobile version bump: linked Info.plist",
		"ios/App/Info.plist",
		{
			outside: {
				f: "<key>CFBundleShortVersionString</key>\n<string>1.0.0</string>",
			},
		},
		"f",
		["mobile", "version", "bump", "patch"],
	],
	[
		"mobile version bump: linked ios directory",
		"ios",
		{
			outside: {
				"d/Info.plist":
					"<key>CFBundleShortVersionString</key>\n<string>1.0.0</string>",
			},
		},
		"d",
		["mobile", "version", "bump", "patch"],
	],
	...["package.json", "package-lock.json", ".claude-plugin/plugin.json"].map(
		(rel) => [
			`publish: linked ${rel}`,
			rel,
			{
				project:
					rel === "package.json"
						? {}
						: { "package.json": '{"name":"p","version":"1.0.0"}' },
				outside: { f: '{"name":"p","version":"1.0.0"}' },
			},
			"f",
			["publish", "--skip-changelog", "--skip-npm", "--skip-github"],
		],
	),
	[
		"publish --skill-bundle: link in the target",
		"badi-skills/skills/badi",
		{
			project: {
				".claude/skills-vault/one/SKILL.md":
					"---\nname: one\ndescription: A test skill with a description that is long enough for the schema check.\n---\n\n# one\n",
			},
			outside: { "d/k": "" },
		},
		"d",
		["publish", "--skill-bundle"],
	],
];

describe("commands refuse links in the project", { skip: !POSIX }, () => {
	for (const [what, link, setup, target, args, opts] of REFUSED) {
		it(what, () => {
			const s = sandbox({ ...setup, links: { [link]: target } });
			const outside = snapshot(s.outside);
			const project = snapshot(s.project);

			const r = badi(s, args, opts);
			assert.notEqual(r.status, 0, r.out);
			assert.ok(r.out.includes(`${link} is a symbolic link`), r.out);
			assert.deepEqual(snapshot(s.outside), outside);
			// Refused before the first change, not half way.
			assert.deepEqual(snapshot(s.project), project);
		});
	}

	for (const dangling of [false, true]) {
		it(`changelog --write: ${dangling ? "dangling link" : "linked file"}`, () => {
			const s = sandbox({
				outside: dangling ? {} : { f: "mine" },
				links: { "CHANGELOG.md": "f" },
			});
			commits(s);
			const outside = snapshot(s.outside);
			const r = badi(s, ["changelog", "--write"]);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, /CHANGELOG\.md is a symbolic link/);
			assert.deepEqual(snapshot(s.outside), outside);
		});
	}

	// The API is a stub loaded before the CLI; it records that it was called.
	const STUB = `import { writeFileSync } from "node:fs";
globalThis.fetch = async () => {
	writeFileSync(process.env.CALLED, "");
	return { ok: true, json: async () => ({ model: "m", content: [{ text: "translated" }] }) };
};
`;
	function translate(s, source) {
		const stub = join(s.home, "stub.mjs");
		writeFileSync(stub, STUB);
		return badi(s, ["ai", "translate", source, "--to", "de"], {
			node: ["--import", stub],
			env: { ANTHROPIC_API_KEY: "dummy", CALLED: join(s.home, "called") },
		});
	}

	it("ai translate: linked output file, refused before the request", () => {
		const s = sandbox({
			project: { "a.md": "text" },
			outside: { f: "mine" },
			links: { "a-de.md": "f" },
		});
		const r = translate(s, "a.md");
		assert.equal(r.status, 1);
		assert.match(r.out, /a-de\.md is a symbolic link/);
		assert.deepEqual(snapshot(s.outside), { f: "mine" });
		assert.equal(existsSync(join(s.home, "called")), false);
	});

	it("ai translate still writes next to its source, in and out of the project", () => {
		const s = sandbox({
			project: { "docs/a.md": "text" },
			outside: { "b.md": "text" },
		});
		for (const source of ["docs/a.md", "../outside/b.md"]) {
			const r = translate(s, source);
			assert.equal(r.status, 0, r.out);
		}
		assert.equal(snapshot(s.project)["docs/a-de.md"], "translated");
		assert.equal(snapshot(s.outside)["b-de.md"], "translated");
	});
});

describe("a link at the name of a file that is deleted", {
	skip: !POSIX,
}, () => {
	for (const [link, args] of [
		[".claude/output-styles/a.md", ["outputstyle", "clear"]],
		[".claude/output-styles/a.md", ["outputstyle", "remove", "a"]],
		[`${WS}/sablonlar/a.md`, ["content", "template", "delete", "a"]],
	]) {
		it(`${args.join(" ")} removes the link, not its target`, () => {
			const s = sandbox({ outside: { f: "mine" }, links: { [link]: "f" } });
			const r = badi(s, args);
			assert.equal(r.status, 0, r.out);
			assert.equal(link in snapshot(s.project), false);
			assert.deepEqual(snapshot(s.outside), { f: "mine" });
		});
	}
});

describe("the same commands in a normal project", () => {
	it("commands migrate and profile", () => {
		const s = sandbox({
			project: {
				".claude/commands/start.md": "start",
				".claude/commands/seo.md": "seo",
				".claude/commands/own.md": "own",
			},
		});
		assert.equal(badi(s, ["commands", "migrate"]).status, 0);
		assert.equal(badi(s, ["commands", "profile", "core", "--yes"]).status, 0);
		let files = snapshot(join(s.project, ".claude"));
		assert.equal(files["commands/seo.md"], undefined);
		assert.equal(files["commands/own.md"], "own");
		assert.equal(JSON.parse(files["commands.profile.json"]).profile, "core");
		assert.equal(badi(s, ["commands", "restore", "--yes"]).status, 0);
		files = snapshot(join(s.project, ".claude"));
		assert.equal(files["commands/seo.md"], "seo");
	});

	it("content commands, output styles, graph and workflow", () => {
		const s = sandbox({ project: { ".claude/memory.md": "# m" } });
		for (const args of [
			["content", "template", "create", "abc"],
			["content", "post", "a topic", "--template", "abc"],
			["content", "brand"],
			["content", "release-notes"],
			["content", "perf", "add", "--file", "a.md", "--platform", "x"],
			["content", "perf", "add", "--file", "b.md", "--platform", "x"],
			["outputstyle", "add", "terse"],
			["outputstyle", "add", "terse"],
			["kb", "graph"],
			["kb", "graph", "--out", "../outside/g.html"],
			["agent", "create", "newone"],
		]) {
			const r = badi(s, args);
			assert.equal(r.status, 0, `${args}: ${r.out}`);
		}
		const files = snapshot(s.project);
		assert.ok(files[join(WS, "icerikler", `${today}-a-topic.md`)]);
		assert.ok(files[join(WS, "marka-sesi.md")]);
		assert.equal(
			files[join(WS, "performans.jsonl")].trim().split("\n").length,
			2,
		);
		assert.ok(files[join(".claude", "output-styles", "terse.md")]);
		assert.ok(files[join(WS, "knowledge-graph.html")]);
		assert.ok(files[join(".claude", "watchers", "newone.md")]);
		assert.ok(snapshot(s.outside)["g.html"]);

		// what is already there is not overwritten
		for (const args of [
			["content", "post", "a topic", "--force"],
			["content", "brand"],
			["content", "release-notes"],
			["agent", "create", "newone"],
		]) {
			assert.equal(badi(s, args).status, 1, args.join(" "));
		}
		assert.deepEqual(snapshot(s.project), files);
	});

	it("agent create --dry-run shows the file and writes nothing", () => {
		const s = sandbox();
		for (const template of [[], ["--template", "project-health"]]) {
			const r = badi(s, ["agent", "create", "w1", ...template, "--dry-run"]);
			assert.equal(r.status, 0, r.out);
			assert.match(r.out, /DRY-RUN/);
			assert.match(r.out, /Would create: .*w1\.md/);
			assert.match(r.out, /^name: w1$/m);
			assert.deepEqual(snapshot(s.project), {});
		}
	});

	it("help describes what taste status reports", () => {
		const r = badi(sandbox(), ["help"]);
		assert.match(r.out, /badi taste status\s+# Variants in this package/);
		assert.doesNotMatch(r.out, /9\/9/);
	});

	it("mobile version bump changes every file", () => {
		const s = sandbox({
			project: {
				"package.json": '{"version":"1.0.0"}',
				"pubspec.yaml": "version: 1.0.0+4\n",
				"ios/App/Info.plist":
					"<key>CFBundleShortVersionString</key>\n<string>1.0.0</string>",
				"android/app/build.gradle": 'versionName "1.0.0"\n',
			},
		});
		const r = badi(s, ["mobile", "version", "bump", "minor"]);
		assert.equal(r.status, 0, r.out);
		assert.equal(r.out.match(/1\.0\.0 -> 1\.1\.0/g).length, 4);
		for (const [rel, text] of Object.entries(snapshot(s.project))) {
			if (text !== "dir") assert.match(text, /1\.1\.0/, rel);
		}
	});

	it("changelog --write inserts above the newest section", () => {
		const s = sandbox({
			project: { "CHANGELOG.md": "# Changelog\n\n## [1.0.0]\n" },
		});
		commits(s);
		const r = badi(s, ["changelog", "--write", "--version", "1.1.0"]);
		assert.equal(r.status, 0, r.out);
		assert.match(
			readFileSync(join(s.project, "CHANGELOG.md"), "utf-8"),
			/^# Changelog\n\n## \[1\.1\.0\][\s\S]*from the repository[\s\S]*## \[1\.0\.0\]\n$/,
		);
	});
});

describe("badi installed without its optional template files", {
	skip: !POSIX,
}, () => {
	it("agent create --template and security init --ci say what is missing", () => {
		const s = sandbox();
		const pkg = join(s.home, "pkg");
		for (const part of ["bin", "lib", "package.json", ".claude/hooks"]) {
			cpSync(join(PKG_ROOT, part), join(pkg, part), { recursive: true });
		}
		symlinkSync(join(PKG_ROOT, "node_modules"), join(pkg, "node_modules"));
		const cli = join(pkg, "bin", "badi.js");

		const a = badi(
			s,
			["agent", "create", "foo", "--template", "project-health"],
			{ cli },
		);
		assert.equal(a.status, 1);
		assert.match(a.out, /template 'project-health' is not part of this badi/);
		assert.doesNotMatch(a.out, /ENOENT/);

		const b = badi(s, ["security", "init", "--ci"], { cli });
		assert.equal(b.status, 1);
		assert.match(b.out, /Template not found/);
		assert.doesNotMatch(b.out, /incomplete|badi doctor/);
		assert.deepEqual(snapshot(s.project), {});
	});
});

describe("badi mcp serve: project resources", { skip: !POSIX }, () => {
	function read(s, name) {
		const res = spawnSync(process.execPath, [CLI, "mcp", "serve"], {
			cwd: s.project,
			encoding: "utf-8",
			timeout: 30000,
			input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: `badi://${name}` } })}\n`,
			env: {
				...process.env,
				HOME: s.home,
				USERPROFILE: s.home,
				BADI_NO_UPDATE_NOTIFIER: "1",
				BADI_TELEMETRY: "off",
			},
		});
		return JSON.parse(res.stdout.trim()).result.contents[0].text;
	}

	it("returns a regular file, and nothing for a link or a huge file", () => {
		const s = sandbox({
			project: {
				".claude/memory.md": "notes",
				".claude/knowledge-base.md": "x".repeat(1024 * 1024 + 1),
			},
			outside: { "d/TaskBoard.md": "private" },
			links: { ".claude/workspace": "d" },
		});
		assert.equal(read(s, "memory"), "notes");
		assert.equal(read(s, "knowledge-base"), "(no file)");
		assert.equal(read(s, "taskboard"), "(no file)");

		rmSync(join(s.project, ".claude", "memory.md"));
		symlinkSync(
			join(s.outside, "d", "TaskBoard.md"),
			join(s.project, ".claude", "memory.md"),
		);
		assert.equal(read(s, "memory"), "(no file)");
	});
});
