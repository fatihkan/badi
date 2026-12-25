// badi wp: wp-sites.json holds WordPress application passwords in recoverable
// form, so its permissions are the protection. They must be right after every
// write, and a file left readable by an older version must be tightened.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const POSIX = process.platform !== "win32";
const TMP = mkdtempSync(join(tmpdir(), "badi-wp-store-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
let home;
let configDir;
let sitesFile;

beforeEach(() => {
	home = join(TMP, `home-${++count}`);
	configDir = join(home, ".config", "badi");
	sitesFile = join(configDir, "wp-sites.json");
	mkdirSync(home);
});

function wp(...args) {
	const r = spawnSync(process.execPath, [CLI, "wp", ...args], {
		encoding: "utf-8",
		timeout: 10000,
		cwd: home,
		env: {
			PATH: join(TMP, "empty-path"),
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			BADI_STATE_HOME: join(home, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
		},
	});
	assert.equal(r.status, 0, r.stderr);
	return r;
}

const mode = (path) => (statSync(path).mode & 0o777).toString(8);
const addSite = (alias, password) =>
	wp(
		"add",
		alias,
		"https://example.com",
		"--method",
		"rest",
		"--app-password",
		password,
	);

function writeLooseStore() {
	mkdirSync(configDir, { recursive: true });
	chmodSync(configDir, 0o755);
	writeFileSync(
		sitesFile,
		JSON.stringify({ sites: [{ alias: "old", url: "u", method: "rest" }] }),
	);
	chmodSync(sitesFile, 0o644);
}

describe("badi wp credential store", () => {
	it("round-trips sites and leaves no temporary file", () => {
		addSite("one", "secret-1");
		addSite("two", "secret-2");
		wp("remove", "one");
		const { sites } = JSON.parse(readFileSync(sitesFile, "utf-8"));
		assert.deepEqual(
			sites.map((s) => s.alias),
			["two"],
		);
		assert.equal(
			Buffer.from(sites[0].appPassword.slice(4), "base64").toString(),
			"secret-2",
		);
		assert.deepEqual(readdirSync(configDir), ["wp-sites.json"]);
	});

	it("creates a 0600 file in a 0700 directory", { skip: !POSIX }, () => {
		const r = addSite("one", "secret");
		assert.equal(mode(sitesFile), "600");
		assert.equal(mode(configDir), "700");
		assert.doesNotMatch(r.stderr, /Tightened/);
	});

	it("a write fixes a loose file and directory", { skip: !POSIX }, () => {
		writeLooseStore();
		addSite("one", "secret");
		assert.equal(mode(sitesFile), "600");
		assert.equal(mode(configDir), "700");
		const { sites } = JSON.parse(readFileSync(sitesFile, "utf-8"));
		assert.equal(sites.length, 2);
	});

	it("a read tightens a loose file and says so once", { skip: !POSIX }, () => {
		writeLooseStore();
		const first = wp("list");
		assert.equal(mode(sitesFile), "600");
		assert.match(first.stdout, /old/);
		const lines = first.stderr.trim().split("\n");
		assert.equal(lines.length, 1);
		assert.match(lines[0], /Tightened permissions of .*0644 -> 0600/);

		assert.equal(wp("list").stderr, "");
	});

	it("leaves a stricter mode alone", { skip: !POSIX }, () => {
		writeLooseStore();
		chmodSync(sitesFile, 0o400);
		assert.equal(wp("list").stderr, "");
		assert.equal(mode(sitesFile), "400");
	});

	it("help says the stored passwords are recoverable", () => {
		const out = wp("--help").stdout;
		assert.match(out, /wp-sites\.json/);
		assert.match(out, /not encrypted/);
		assert.match(out, /recover/);
	});
});
