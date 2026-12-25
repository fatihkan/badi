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
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
		'#!/bin/sh\necho "git $*" >> "$CALLS"\nfor last; do :; done\n/bin/mkdir "$last"\n',
		{ mode: 0o755 },
	);
	writeFileSync(
		join(STUBS, "npm"),
		'#!/bin/sh\necho "npm $*" >> "$CALLS"\n[ -z "$NPM_FAIL" ]\n',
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
		["badi-plugin-four", "four", "npm"],
		["@acme/badi-plugin-five", "five", "npm"],
		["six@1.2.0", "six@1.2.0", "npm"],
		["./seven", "seven", "npm"],
		["../eight", "eight", "npm"],
		["/somewhere/else/nine", "nine", "npm"],
	];
	for (const [source, name, tool] of cases) {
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
			assert.ok(calls.includes(source), "the source is passed on unchanged");
		});
	}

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
		const r = run(["install", "../fresh"], { NPM_FAIL: "1" });
		assert.equal(r.status, 1);
		assert.match(r.stderr, /Plugin install failed/);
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
