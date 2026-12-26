// badi plugin: a name or source on the command line must stay one directory
// directly under .claude/plugins. remove deletes that path recursively, and
// install deletes it again when a download fails.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { isPluginName, pluginPath } from "../lib/commands/plugin/_shared.js";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const POSIX = process.platform !== "win32";
const TMP = mkdtempSync(join(tmpdir(), "badi-plugin-remove-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// The only programs on PATH: stand-ins that record their arguments. git creates
// the directory it was told to clone into; npm succeeds unless NPM_FAIL is set.
const STUBS = join(TMP, "stubs");
const CALLS = join(TMP, "calls.log");
mkdirSync(STUBS);
if (POSIX) {
	writeFileSync(
		join(STUBS, "git"),
		'#!/bin/sh\necho "git $*" >> "$CALLS"\necho "cwd=$(/bin/pwd -P)" >> "$CALLS"\nfor last; do :; done\n/bin/mkdir "$last"\n',
		{ mode: 0o755 },
	);
	writeFileSync(
		join(STUBS, "npm"),
		'#!/bin/sh\necho "npm $*" >> "$CALLS"\necho "cwd=$(/bin/pwd -P)" >> "$CALLS"\n[ -z "$NPM_FAIL" ] || { printf "bad \\033[2J" >&2; exit 1; }\n',
		{ mode: 0o755 },
	);
}

let count = 0;
let project;
let plugins;

beforeEach(() => {
	project = join(TMP, `project-${++count}`);
	plugins = join(project, ".claude", "plugins");
	mkdirSync(join(plugins, "demo"), { recursive: true });
	writeFileSync(join(plugins, "demo", "badi-plugin.json"), '{"name":"demo"}');
	writeFileSync(join(project, ".claude", "settings.json"), "{}");
	writeFileSync(join(project, "keep.txt"), "keep");
	rmSync(CALLS, { force: true });
});

function run(args, extraEnv = {}) {
	return spawnSync(process.execPath, [CLI, "plugin", ...args], {
		encoding: "utf-8",
		timeout: 10000,
		cwd: project,
		env: {
			PATH: STUBS,
			HOME: join(TMP, "home"),
			USERPROFILE: join(TMP, "home"),
			XDG_CONFIG_HOME: join(TMP, "home", ".config"),
			BADI_STATE_HOME: join(TMP, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			CALLS,
			...extraEnv,
		},
	});
}

function assertUntouched() {
	assert.deepEqual(readdirSync(project).sort(), [".claude", "keep.txt"]);
	assert.deepEqual(readdirSync(join(project, ".claude")).sort(), [
		"plugins",
		"settings.json",
	]);
	assert.deepEqual(readdirSync(plugins), ["demo"]);
	assert.ok(existsSync(join(plugins, "demo", "badi-plugin.json")));
}

const BAD_NAMES = [
	".",
	"..",
	"../",
	"../..",
	"../plugins/demo",
	"./demo",
	"demo/",
	"demo/..",
	"a/b",
	"..\\..",
	"demo\\..",
	".hidden",
	" ",
	".. ",
	"demo.",
	"a\nb",
	"a\u001b[2Jb",
];

describe("plugin names", () => {
	it("accepts names install produces", () => {
		for (const name of ["demo", "demo@1.2.0", "my_plugin", "A.b-c", "x@^1"]) {
			assert.equal(isPluginName(name), true, name);
			assert.equal(pluginPath(plugins, name), join(plugins, name));
		}
	});

	it("refuses everything that is not one plain directory name", () => {
		for (const name of [...BAD_NAMES, "", undefined, join(TMP, "x")]) {
			assert.equal(isPluginName(name), false, JSON.stringify(name));
			assert.equal(pluginPath(plugins, name), null);
		}
	});
});

describe("badi plugin remove", () => {
	it("removes an installed plugin and nothing else", () => {
		mkdirSync(join(plugins, "other"));
		const r = run(["remove", "demo"]);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(readdirSync(plugins), ["other"]);
		assert.ok(existsSync(join(project, ".claude", "settings.json")));
	});

	it("refuses unsafe names and deletes nothing", () => {
		for (const name of [...BAD_NAMES, project]) {
			const r = run(["remove", name]);
			assert.equal(r.status, 1, JSON.stringify(name));
			assert.match(r.stderr, /Invalid plugin name/);
			assert.ok(!r.stderr.includes("\u001b[2J"), "raw escape sequence printed");
			assertUntouched();
		}
	});

	it("reports an unknown plugin", () => {
		const r = run(["remove", "missing"]);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /not found/);
		assertUntouched();
	});

	it("removes a link, not the directory it points to", { skip: !POSIX }, () => {
		const outside = join(TMP, `outside-${count}`);
		mkdirSync(outside);
		writeFileSync(join(outside, "work.txt"), "work");
		symlinkSync(outside, join(plugins, "linked"));

		const r = run(["remove", "linked"]);
		assert.equal(r.status, 0, r.stderr);
		assertUntouched();
		assert.equal(readFileSync(join(outside, "work.txt"), "utf-8"), "work");
	});

	it("removes a dangling link", { skip: !POSIX }, () => {
		symlinkSync(join(TMP, "gone"), join(plugins, "dangling"));
		const r = run(["remove", "dangling"]);
		assert.equal(r.status, 0, r.stderr);
		assertUntouched();
	});
});

describe("badi plugin show", () => {
	it("shows an installed plugin", () => {
		const r = run(["show", "demo"]);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /Plugin: demo/);
	});

	it("does not read a manifest outside the plugins directory", () => {
		writeFileSync(
			join(project, ".claude", "badi-plugin.json"),
			'{"name":"outside-manifest"}',
		);
		for (const name of ["..", "../../.claude", "demo/../.."]) {
			const r = run(["show", name]);
			assert.equal(r.status, 1, name);
			assert.match(r.stderr, /Invalid plugin name/);
			assert.doesNotMatch(r.stdout, /outside-manifest/);
		}
	});
});

describe("badi plugin install: directory name", { skip: !POSIX }, () => {
	const cases = [
		["https://github.com/acme/badi-plugin-one.git", "one", "git"],
		["https://github.com/acme/two", "two", "git"],
		["git@example.com:three.git", "three", "git"],
		[
			"owner/badi-plugin-ten",
			"ten",
			"git",
			"https://github.com/owner/badi-plugin-ten.git",
		],
		[
			"github:owner/eleven",
			"eleven",
			"git",
			"https://github.com/owner/eleven.git",
		],
		[
			"git+https://example.com/acme/twelve",
			"twelve",
			"git",
			"https://example.com/acme/twelve",
		],
		["ssh://example.com/acme/thirteen", "thirteen", "git"],
		[
			"../local/fourteen.git",
			"fourteen",
			"git",
			() => join(realpathSync(project), "..", "local", "fourteen.git"),
		],
		["badi-plugin-four", "four", "npm"],
		["@acme/badi-plugin-five", "five", "npm"],
		["six@1.2.0", "six@1.2.0", "npm"],
		["seven@^1.2 || 3.x", "seven@^1.2 || 3.x", "npm"],
	];
	for (const [source, name, tool, passedOn = source] of cases) {
		it(`${source} -> ${name}`, () => {
			const r = run(["install", source]);
			assert.equal(r.status, 0, r.stderr);
			assert.deepEqual(readdirSync(plugins).sort(), ["demo", name].sort());
			assert.deepEqual(readdirSync(join(project, ".claude")).sort(), [
				"plugins",
				"settings.json",
			]);
			const calls = readFileSync(CALLS, "utf-8");
			assert.ok(calls.startsWith(`${tool} `), calls);
			const expected = typeof passedOn === "function" ? passedOn() : passedOn;
			assert.ok(calls.includes(`-- ${expected}`), calls);
		});
	}

	it("npm pack runs no scripts and not in the project", () => {
		writeFileSync(join(project, ".npmrc"), "registry=https://example.invalid/");
		const r = run(["install", "badi-plugin-four"]);
		assert.equal(r.status, 0, r.stderr);
		const calls = readFileSync(CALLS, "utf-8");
		assert.match(calls, /^npm pack --ignore-scripts --pack-destination \//);
		const dest = calls.match(/--pack-destination (\S+)/)[1];
		assert.equal(dest, realpathSync(join(plugins, "four")));
		const cwd = calls.match(/^cwd=(.*)$/m)[1];
		const work = realpathSync(join(TMP, "home", ".config", "badi", "work"));
		assert.equal(dirname(cwd), work);
		// and nothing of it stays behind
		assert.deepEqual(readdirSync(work), []);
	});

	it("git clone does not run in the project", () => {
		const r = run(["install", "owner/twenty"]);
		assert.equal(r.status, 0, r.stderr);
		const calls = readFileSync(CALLS, "utf-8");
		const work = realpathSync(join(TMP, "home", ".config", "badi", "work"));
		assert.equal(dirname(calls.match(/^cwd=(.*)$/m)[1]), work);
		assert.deepEqual(readdirSync(work), []);
		assert.ok(
			calls.includes(` ${join(realpathSync(plugins), "twenty")}\n`),
			calls,
		);
	});

	it("says that an npm package is stored and not unpacked", () => {
		const r = run(["install", "badi-plugin-four"]);
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /stored as a \.tgz archive.*does not unpack it/);
		assert.doesNotMatch(r.stdout, /installed successfully|not found/);
		assert.match(run([]).stdout, /npm package is stored as a \.tgz/);
	});

	it("refuses sources npm would build, and names the accepted forms", () => {
		for (const source of [
			"./seven",
			"../eight",
			"/somewhere/else/nine",
			"~/ten",
			"file:../eleven",
			"twelve.tgz",
			"https://example.com/x/thirteen.tgz",
			"https://example.com/acme/fourteen",
			"gitlab:acme/fifteen",
			"acme/sixteen#v1",
			"https://github.com/acme/seventeen#v1",
			"alias@npm:other",
			"alias@github:acme/x",
			"alias@../x",
			"git@example.com:eighteen",
		]) {
			const r = run(["install", source]);
			assert.equal(r.status, 1, source);
			assert.match(r.stderr, /Unsupported plugin source/, source);
			assert.match(r.stderr, /owner\/repo/);
			assert.match(r.stderr, /@scope\/name/);
			assert.equal(existsSync(CALLS), false, source);
			assertUntouched();
		}
	});

	it("refuses a source without a usable name before running anything", () => {
		for (const source of [
			"..",
			"../..",
			"@acme/..",
			"badi-plugin-..",
			"badi-plugin-",
			"https://github.com/acme/...git",
		]) {
			const r = run(["install", source]);
			assert.equal(r.status, 1, source);
			assert.match(r.stderr, /Invalid plugin name/);
			assert.equal(existsSync(CALLS), false, source);
			assertUntouched();
		}
	});

	it("a failed download cleans up only its own directory", () => {
		mkdirSync(join(project, ".claude", "agents"));
		const r = run(["install", "fresh"], { NPM_FAIL: "1" });
		assert.equal(r.status, 1);
		assert.match(r.stderr, /Plugin install failed/);
		assert.ok(!r.stderr.includes("\u001b[2J"), "raw npm output printed");
		assert.deepEqual(readdirSync(plugins), ["demo"]);
		assert.ok(existsSync(join(project, ".claude", "agents")));
	});

	it("a dangling link counts as installed", () => {
		symlinkSync(join(TMP, "gone"), join(plugins, "taken"));
		const r = run(["install", "taken"]);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /already installed/);
		assert.ok(lstatSync(join(plugins, "taken")).isSymbolicLink());
		assert.equal(existsSync(CALLS), false);
	});
});

// The entry was always checked; the directory it sits in was not.
describe("badi plugin with a linked parent directory", { skip: !POSIX }, () => {
	for (const linked of [".claude/plugins", ".claude"]) {
		for (const args of [
			["remove", "demo"],
			["install", "fresh"],
			["install", "https://github.com/acme/fresh"],
		]) {
			it(`${linked} is a link: ${args.join(" ")} is refused`, () => {
				const outside = join(TMP, `outside-${count}`);
				renameSync(join(project, linked), outside);
				symlinkSync(outside, join(project, linked));
				const before = readdirSync(outside, { recursive: true }).sort();

				const r = run(args);
				assert.equal(r.status, 1);
				assert.ok(r.stderr.includes(`${linked} is a symbolic link`), r.stderr);
				assert.deepEqual(
					readdirSync(outside, { recursive: true }).sort(),
					before,
				);
				assert.equal(existsSync(CALLS), false);
			});
		}
	}
});

describe("plugin manifest text on the terminal", () => {
	it("control characters are escaped by list, show, doctor and graph", () => {
		const evil = "x\u001b[2J\u009by\n\u202ez";
		writeFileSync(
			join(plugins, "demo", "badi-plugin.json"),
			JSON.stringify({
				name: evil,
				version: evil,
				description: evil,
				agents: [evil],
				commands: "not a list",
				hooks: [evil],
				skills: { [evil]: [1] },
				badi: { apiVersion: evil, dependsOn: [`dep-${evil}`] },
			}),
		);
		for (const args of [["list"], ["show", "demo"], ["doctor"], ["graph"]]) {
			const r = run(args, { FORCE_COLOR: "0" });
			const out = r.stdout + r.stderr;
			assert.ok(out.includes("x\\u001b[2J\\u009by"), `${args}: ${out}`);
			for (const ch of ["\u001b", "\u009b", "\u202e"]) {
				assert.ok(!out.includes(ch), args.join(" "));
			}
		}
	});
});
