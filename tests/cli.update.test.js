import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
const PKG_HOOKS = resolve(__dirname, "..", ".claude", "hooks");
const TMP = resolve(__dirname, "..", ".test-tmp-update");

// The CLI reads preferences and writes telemetry under the home directory;
// give it one of its own so a run never touches the developer's.
const HOME = mkdtempSync(join(tmpdir(), "badi-update-home-"));
const ENV = {
	...process.env,
	HOME,
	USERPROFILE: HOME,
	BADI_STATE_HOME: join(HOME, "state"),
	XDG_CONFIG_HOME: join(HOME, "xdg"),
	BADI_PREFS_HOME: HOME,
	BADI_NO_UPDATE_NOTIFIER: "1",
	BADI_TELEMETRY: "off",
	FORCE_COLOR: "0",
	// No such directory: no scheduler and no package manager is in reach.
	PATH: join(HOME, "bin"),
};

function run(args = []) {
	const res = spawnSync(process.execPath, [CLI, ...args], {
		encoding: "utf-8",
		timeout: 20000,
		env: ENV,
	});
	return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

const hook = (name) => join(TMP, ".claude", "hooks", name);
const shipped = (name) => readFileSync(join(PKG_HOOKS, name));
const VERSION = JSON.parse(
	readFileSync(resolve(__dirname, "..", "package.json"), "utf-8"),
).version;
const STALE = "// a hook script from an older badi\n";

describe("badi update", () => {
	before(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true });
		mkdirSync(TMP, { recursive: true });
		run(["init", "--target", TMP, "--harness", "claude", "--no-save"]);
	});

	after(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true });
		rmSync(HOME, { recursive: true, force: true });
	});

	it("throws an error when .claude/ directory is missing", () => {
		const emptyDir = resolve(TMP, "..", ".test-empty");
		mkdirSync(emptyDir, { recursive: true });
		try {
			const res = run(["update", "--target", emptyDir]);
			assert.equal(res.status, 1);
			assert.match(res.out, /No harness installation detected/);
		} finally {
			rmSync(emptyDir, { recursive: true });
		}
	});

	it("says so when there is nothing to add and the hook scripts are current", () => {
		const res = run(["update", "--target", TMP]);
		assert.equal(res.status, 0, res.out);
		assert.match(res.out, /Update complete/);
		assert.match(res.out, /No new files added/);
		assert.match(res.out, /hook scripts already match the installed badi/);
		assert.equal(existsSync(join(TMP, ".claude", "backups")), false);
	});

	it("describes safe mode as keeping hook scripts current", () => {
		const res = run(["update", "--target", TMP]);
		assert.match(res.out, /Safe update \(.*keeps hook scripts current/);
		assert.doesNotMatch(res.out, /existing files preserved, adds new ones/);
	});

	it("safe update preserves existing non-hook files and refreshes stale hook scripts", () => {
		const settings = join(TMP, ".claude", "settings.json");
		const index = join(TMP, ".claude", "command-index.md");
		const mySettings = '{"permissions":{"allow":["Bash(ls:*)"]},"hooks":{}}\n';
		writeFileSync(settings, mySettings);
		writeFileSync(index, "# my own index\n");
		writeFileSync(hook("guard-bash.mjs"), STALE);
		rmSync(hook("log-changes.mjs"));

		const res = run(["update", "--target", TMP]);

		assert.equal(res.status, 0, res.out);
		// Existing files that are not hook scripts are still never changed.
		assert.equal(readFileSync(settings, "utf-8"), mySettings);
		assert.equal(readFileSync(index, "utf-8"), "# my own index\n");
		// Hook scripts are badi's code and always match the installed package.
		assert.deepEqual(
			readFileSync(hook("guard-bash.mjs")),
			shipped("guard-bash.mjs"),
		);
		assert.deepEqual(
			readFileSync(hook("log-changes.mjs")),
			shipped("log-changes.mjs"),
		);
		// The summary lists what was replaced and where the old copy went.
		assert.match(res.out, /2 hook scripts refreshed/);
		assert.match(res.out, /\.claude\/hooks\/guard-bash\.mjs \(differed\)/);
		assert.match(res.out, /\.claude\/hooks\/log-changes\.mjs \(was missing\)/);
		assert.match(res.out, /1 new files added/);
		const saved = res.out.match(/Previous copies saved in: (\S+)/);
		assert.ok(saved, res.out);
		assert.match(
			saved[1],
			/^\.claude[/\\]backups[/\\]hooks-before-update-\d{4}-\d{2}-\d{2}-\d{6}$/,
		);
		assert.match(res.out, /kept until five newer hook backups exist/);
		assert.deepEqual(readdirSync(join(TMP, saved[1])), ["guard-bash.mjs"]);
		assert.equal(
			readFileSync(join(TMP, saved[1], "guard-bash.mjs"), "utf-8"),
			STALE,
		);
		assert.doesNotMatch(res.out, /No new files added/);
	});

	it("--dry-run lists the hook scripts it would refresh and changes nothing", () => {
		writeFileSync(hook("guard-bash.mjs"), STALE);
		const backups = join(TMP, ".claude", "backups");
		const before = JSON.stringify(readdirSync(backups, { recursive: true }));

		const res = run(["update", "--target", TMP, "--dry-run"]);

		assert.equal(res.status, 0, res.out);
		assert.match(res.out, /1 hook scripts would be refreshed/);
		assert.match(res.out, /\.claude\/hooks\/guard-bash\.mjs \(differed\)/);
		assert.match(res.out, /Previous copies would be saved in: /);
		assert.doesNotMatch(res.out, /No new files added/);
		assert.equal(readFileSync(hook("guard-bash.mjs"), "utf-8"), STALE);
		assert.equal(
			JSON.stringify(readdirSync(backups, { recursive: true })),
			before,
		);
	});

	it("exits 1 and says the update is incomplete when the hook scripts cannot be refreshed", () => {
		writeFileSync(hook("guard-bash.mjs"), STALE);
		rmSync(hook("log-changes.mjs"));
		mkdirSync(hook("log-changes.mjs"));
		try {
			const res = run(["update", "--target", TMP]);
			assert.equal(res.status, 1, res.out);
			assert.match(
				res.out,
				/Hook scripts were NOT refreshed: .*log-changes\.mjs is a directory/,
			);
			assert.match(res.out, /Update incomplete/);
			assert.doesNotMatch(res.out, /Update complete/);
			// One unit: nothing was replaced, not even the hook that could be.
			assert.equal(readFileSync(hook("guard-bash.mjs"), "utf-8"), STALE);
		} finally {
			rmSync(hook("log-changes.mjs"), { recursive: true });
		}
	});

	it("refuses to put its hook scripts over a newer badi's, and --force installs them", () => {
		const stamp = hook(".badi-hooks-version");
		writeFileSync(hook("guard-bash.mjs"), STALE);
		writeFileSync(stamp, "999.0.0\n");

		const refused = run(["update", "--target", TMP]);

		assert.equal(refused.status, 1, refused.out);
		assert.match(
			refused.out,
			/Hook scripts were NOT refreshed: the hook scripts in this project come from badi 999\.0\.0, this is badi /,
		);
		assert.match(refused.out, /Upgrade badi to 999\.0\.0 or later/);
		assert.doesNotMatch(refused.out, /then run: badi update/);
		assert.equal(readFileSync(hook("guard-bash.mjs"), "utf-8"), STALE);
		assert.equal(readFileSync(stamp, "utf-8"), "999.0.0\n");

		const forced = run(["update", "--target", TMP, "--force"]);

		assert.equal(forced.status, 0, forced.out);
		assert.deepEqual(
			readFileSync(hook("guard-bash.mjs")),
			shipped("guard-bash.mjs"),
		);
		assert.equal(readFileSync(stamp, "utf-8"), `${VERSION}\n`);
	});

	it("badi list --hooks does not list the version stamp", () => {
		assert.ok(existsSync(hook(".badi-hooks-version")));
		const res = run(["list", "--hooks", "--target", TMP]);
		assert.match(res.out, /guard-bash/);
		assert.doesNotMatch(res.out, /badi-hooks-version/);
	});

	it("update --force overwrites settings.json and says so up front", () => {
		const settings = join(TMP, ".claude", "settings.json");
		writeFileSync(settings, '{"hooks":{},"mine":true}\n');

		const res = run(["update", "--target", TMP, "--force"]);

		assert.equal(res.status, 0, res.out);
		assert.match(
			res.out,
			/Overwritten, your own edits included[\s\S]*after a copy is saved: \.claude\/settings\.json/,
		);
		assert.doesNotMatch(readFileSync(settings, "utf-8"), /"mine"/);
		assert.deepEqual(
			readFileSync(hook("guard-bash.mjs")),
			shipped("guard-bash.mjs"),
		);
	});
});
