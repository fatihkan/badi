// `badi update` keeps a project's hook scripts current, `badi doctor` reports
// the ones that are not.
//
// Hook scripts are copied into each project, but they are badi's code. A safe
// update used to skip every file that already existed, so a project kept its
// old hooks after the package was upgraded, and restoring one missing hook
// next to an old _util.mjs left a hook that died on a missing export.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { makeShippedFilter } from "../lib/harnesses/_shipped.js";
import claude from "../lib/harnesses/claude.js";
import qwen from "../lib/harnesses/qwen.js";
import {
	compareShippedHooks,
	isHookPath,
	refreshShippedHooks,
} from "../lib/helpers.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const PKG_ROOT = resolve(__dirname, "..");
const SRC = join(PKG_ROOT, ".claude");
const POSIX = process.platform !== "win32";

const isShipped = makeShippedFilter();
// Worked out here rather than taken from the code under test: the files in the
// package's hooks/ directory that the shipped-files filter lets through.
const SHIPPED_HOOKS = readdirSync(join(SRC, "hooks"), { withFileTypes: true })
	.filter((e) => e.isFile() && isShipped(`hooks/${e.name}`))
	.map((e) => e.name)
	.sort();

const tmpDirs = [];
function mkTmp(prefix = "badi-hookfresh-") {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}
after(() => {
	for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function project(harness) {
	const target = mkTmp();
	harness.install({ target, src: SRC });
	return target;
}

const hookPath = (target, name) => join(target, ".claude", "hooks", name);
const shipped = (name) => readFileSync(join(SRC, "hooks", name));
const OLD_UTIL = "// an older _util.mjs\nexport const OLD = 1;\n";

function assertHooksCurrent(target) {
	for (const name of SHIPPED_HOOKS) {
		assert.ok(lstatSync(hookPath(target, name)).isFile(), name);
		assert.deepEqual(readFileSync(hookPath(target, name)), shipped(name), name);
	}
}

// Every file under root with its content; links are recorded, not followed.
function snapshot(root) {
	const out = {};
	const walk = (dir) => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = join(dir, e.name);
			const rel = relative(root, p).split(sep).join("/");
			if (e.isDirectory()) {
				out[`${rel}/`] = "dir";
				walk(p);
			} else if (e.isSymbolicLink()) out[rel] = "link";
			else out[rel] = readFileSync(p).toString("base64");
		}
	};
	walk(root);
	return out;
}

function hookBackups(target) {
	const root = join(target, ".claude", "backups");
	const out = [];
	if (!existsSync(root)) return out;
	for (const day of readdirSync(root, { withFileTypes: true })) {
		if (!day.isDirectory()) continue;
		for (const name of readdirSync(join(root, day.name))) {
			if (name.startsWith("hooks-before-update-")) {
				out.push({ day: day.name, name, dir: join(root, day.name, name) });
			}
		}
	}
	return out;
}

function localDay(d = new Date()) {
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// A dry run lists every file it would skip; keep that out of the test output.
function quietly(fn) {
	const log = console.log;
	console.log = () => {};
	try {
		return fn();
	} finally {
		console.log = log;
	}
}

// Turn .claude/hooks into a link whose target has a ".." right after another
// link. The kernel follows the inner link before going up; Node's realpath
// collapses "inner/.." without looking, so the two reach different directories.
function splitHooksDir(target) {
	const dot = join(target, ".claude");
	mkdirSync(join(dot, "deep", "dir"), { recursive: true });
	renameSync(join(dot, "hooks"), join(dot, "deep", "hooksB"));
	mkdirSync(join(dot, "hooksB"));
	writeFileSync(join(dot, "hooksB", "guard-bash.mjs"), "// what runs\n");
	symlinkSync(join("deep", "dir"), join(dot, "inner"));
	// Written out, not joined: path.join would collapse the ".." itself.
	symlinkSync("inner/../hooksB", join(dot, "hooks"));
}

function hookCheck(harness, target) {
	const report = harness.doctor({ target });
	const check = report.checks.find((c) =>
		/hook scripts match the installed badi/i.test(c.label),
	);
	return { report, check };
}

it("the package ships a hook set with a shared helper", () => {
	assert.ok(SHIPPED_HOOKS.includes("_util.mjs"));
	assert.ok(SHIPPED_HOOKS.includes("inject-active-plan.mjs"));
	assert.ok(SHIPPED_HOOKS.length >= 10, `only ${SHIPPED_HOOKS.length} hooks`);
});

for (const harness of [claude, qwen]) {
	describe(`${harness.id} harness: update keeps hook scripts current`, () => {
		it("safe update replaces a stale hook set as one unit and backs the old copies up", () => {
			const target = project(harness);
			const oldGuard = `${shipped("guard-bash.mjs")}\n// local edit\n`;
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);
			writeFileSync(hookPath(target, "guard-bash.mjs"), oldGuard);

			const dayBefore = localDay();
			const r = harness.update({ target, src: SRC });
			const dayAfter = localDay();

			assertHooksCurrent(target);
			assert.equal(r.hooks.error, null);
			assert.deepEqual(r.hooks.refreshed, [
				{ file: "hooks/_util.mjs", was: "differs" },
				{ file: "hooks/guard-bash.mjs", was: "differs" },
			]);

			const backups = hookBackups(target);
			assert.equal(backups.length, 1);
			assert.ok([dayBefore, dayAfter].includes(backups[0].day), backups[0].day);
			assert.match(backups[0].name, /^hooks-before-update-\d{6}$/);
			assert.equal(r.hooks.backupDir, backups[0].dir);
			assert.deepEqual(readdirSync(backups[0].dir).sort(), [
				"_util.mjs",
				"guard-bash.mjs",
			]);
			assert.equal(
				readFileSync(join(backups[0].dir, "_util.mjs"), "utf-8"),
				OLD_UTIL,
			);
			assert.equal(
				readFileSync(join(backups[0].dir, "guard-bash.mjs"), "utf-8"),
				oldGuard,
			);
			// Copies of project files must not end up in a commit.
			assert.match(
				readFileSync(join(target, ".claude", "backups", ".gitignore"), "utf-8"),
				/^\*$/m,
			);
		});

		it("update --force saves the hook scripts it replaces as well", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// local edit\n");

			const r = harness.update({ target, src: SRC, force: true });

			assertHooksCurrent(target);
			const backups = hookBackups(target);
			assert.equal(backups.length, 1);
			assert.equal(r.hooks.backupDir, backups[0].dir);
			assert.equal(
				readFileSync(join(backups[0].dir, "guard-bash.mjs"), "utf-8"),
				"// local edit\n",
			);
		});

		it("leaves a hook file badi does not ship alone", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "my-own-hook.mjs"), "// mine\n");
			writeFileSync(hookPath(target, "notes.txt"), "mine too\n");
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);

			harness.update({ target, src: SRC });

			assertHooksCurrent(target);
			assert.equal(
				readFileSync(hookPath(target, "my-own-hook.mjs"), "utf-8"),
				"// mine\n",
			);
			assert.equal(
				readFileSync(hookPath(target, "notes.txt"), "utf-8"),
				"mine too\n",
			);
			assert.deepEqual(readdirSync(hookBackups(target)[0].dir), ["_util.mjs"]);
		});

		it("safe update leaves settings.json and other existing files untouched", () => {
			const target = project(harness);
			const kept = {
				".claude/settings.json":
					'{"permissions":{"allow":["Bash(ls:*)"]},"hooks":{}}\n',
				".claude/command-index.md": "# my own index\n",
				".claude/agents/auditor.md": "---\nname: auditor\n---\nmine\n",
			};
			if (existsSync(join(target, ".qwen", "settings.json"))) {
				kept[".qwen/settings.json"] = '{"hooks":{},"mine":true}\n';
			}
			for (const [rel, body] of Object.entries(kept)) {
				writeFileSync(join(target, ...rel.split("/")), body);
			}
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");

			harness.update({ target, src: SRC });

			for (const [rel, body] of Object.entries(kept)) {
				assert.equal(
					readFileSync(join(target, ...rel.split("/")), "utf-8"),
					body,
					rel,
				);
			}
			assertHooksCurrent(target);
		});

		it("--dry-run reports what would be refreshed and changes nothing", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);
			rmSync(hookPath(target, "guard-bash.mjs"));
			const before = snapshot(target);

			const r = quietly(() =>
				harness.update({ target, src: SRC, dryRun: true }),
			);

			assert.deepEqual(snapshot(target), before);
			assert.deepEqual(r.hooks.refreshed, [
				{ file: "hooks/_util.mjs", was: "differs" },
				{ file: "hooks/guard-bash.mjs", was: "missing" },
			]);
			assert.match(r.hooks.backupDir, /hooks-before-update-\d{6}$/);
			assert.deepEqual(r.hooks.backedUp, ["hooks/_util.mjs"]);
		});

		it("a missing hook is not restored beside an old _util.mjs", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);
			rmSync(hookPath(target, "inject-active-plan.mjs"));

			harness.update({ target, src: SRC });

			assertHooksCurrent(target);
			// The restored hook has to load: beside the old helper it died while
			// its imports were linked, before its fail-safe was registered.
			const home = mkTmp("badi-hookfresh-home-");
			const res = spawnSync(
				process.execPath,
				[hookPath(target, "inject-active-plan.mjs")],
				{
					cwd: target,
					input: JSON.stringify({ prompt: "hello" }),
					encoding: "utf-8",
					timeout: 20000,
					env: {
						...process.env,
						HOME: home,
						USERPROFILE: home,
						BADI_STATE_HOME: join(home, "state"),
						XDG_CONFIG_HOME: join(home, "xdg"),
						BADI_NO_UPDATE_NOTIFIER: "1",
						BADI_TELEMETRY: "off",
					},
				},
			);
			assert.equal(res.status, 0, res.stderr);
			assert.doesNotMatch(res.stderr, /SyntaxError|does not provide an export/);
		});

		it("an up-to-date project is left alone", () => {
			const target = project(harness);
			const before = snapshot(target);

			const r = harness.update({ target, src: SRC });

			assert.deepEqual(snapshot(target), before);
			assert.deepEqual(r.hooks.refreshed, []);
			assert.equal(r.hooks.unchanged, SHIPPED_HOOKS.length);
			assert.equal(r.hooks.backupDir, null);
			assert.equal(r.copied, 0);
		});

		it("line endings alone do not make a hook stale", () => {
			const target = project(harness);
			const crlf = shipped("guard-bash.mjs")
				.toString("utf-8")
				.replaceAll("\n", "\r\n");
			writeFileSync(hookPath(target, "guard-bash.mjs"), crlf);

			const r = harness.update({ target, src: SRC });

			assert.deepEqual(r.hooks.refreshed, []);
			assert.equal(
				readFileSync(hookPath(target, "guard-bash.mjs"), "utf-8"),
				crlf,
			);
			assert.equal(hookCheck(harness, target).check.status, "pass");
		});

		it("a directory where a hook script belongs stops the refresh and leaves the set as it was", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);
			rmSync(hookPath(target, "guard-bash.mjs"));
			mkdirSync(hookPath(target, "guard-bash.mjs"));
			const before = snapshot(target);

			const r = harness.update({ target, src: SRC });

			assert.match(r.hooks.error, /hooks\/guard-bash\.mjs is a directory/);
			assert.deepEqual(r.hooks.refreshed, []);
			assert.deepEqual(snapshot(target), before);
		});

		it("refuses to write backups through something that is not a directory", () => {
			const target = project(harness);
			writeFileSync(join(target, ".claude", "backups"), "not a directory\n");
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);
			const before = snapshot(target);

			const r = harness.update({ target, src: SRC });

			assert.match(r.hooks.error, /backup location .* is not a directory/);
			assert.deepEqual(r.hooks.refreshed, []);
			assert.deepEqual(snapshot(target), before);
		});

		it("refuses to write backups through a symbolic link", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const outside = mkTmp("badi-hookfresh-outside-");
			symlinkSync(outside, join(target, ".claude", "backups"));
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);

			const r = harness.update({ target, src: SRC });

			assert.match(r.hooks.error, /backup location .* is a symbolic link/);
			assert.deepEqual(readdirSync(outside), []);
			assert.equal(
				readFileSync(hookPath(target, "_util.mjs"), "utf-8"),
				OLD_UTIL,
			);
		});

		it("replaces a symlinked hook without reading or writing through the link", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const outside = mkTmp("badi-hookfresh-outside-");
			const secret = join(outside, "private.txt");
			writeFileSync(secret, "PRIVATE-CONTENT\n");
			rmSync(hookPath(target, "guard-bash.mjs"));
			symlinkSync(secret, hookPath(target, "guard-bash.mjs"));

			const r = harness.update({ target, src: SRC });

			assertHooksCurrent(target);
			assert.equal(readFileSync(secret, "utf-8"), "PRIVATE-CONTENT\n");
			assert.deepEqual(r.hooks.refreshed, [
				{ file: "hooks/guard-bash.mjs", was: "link" },
			]);
			assert.match(r.hooks.notes.join("\n"), /symbolic link/);
			// The link target is someone else's file: no copy of it anywhere.
			assert.deepEqual(hookBackups(target), []);
			for (const body of Object.values(snapshot(join(target, ".claude")))) {
				assert.ok(
					!Buffer.from(body, "base64").includes("PRIVATE-CONTENT"),
					"link target content was copied into the project",
				);
			}
		});

		it("does not vouch for a hooks directory that Node resolves to a different place", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			splitHooksDir(target);
			// Read through the link, the set looks current: that is the trap.
			for (const name of SHIPPED_HOOKS) {
				assert.deepEqual(
					readFileSync(hookPath(target, name)),
					shipped(name),
					name,
				);
			}
			const before = snapshot(target);

			const { check } = hookCheck(harness, target);
			const r = harness.update({ target, src: SRC });

			assert.equal(check.status, "fail");
			assert.match(
				check.detail.join("\n"),
				/symbolic link that Node resolves to a different place/,
			);
			assert.match(r.hooks.error, /is behind a symbolic link/);
			assert.deepEqual(r.hooks.refreshed, []);
			assert.deepEqual(snapshot(target), before);
		});

		it("works through a plainly linked hooks directory", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const dot = join(target, ".claude");
			renameSync(join(dot, "hooks"), join(target, "shared-hooks"));
			symlinkSync(join("..", "shared-hooks"), join(dot, "hooks"));
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");
			assert.equal(hookCheck(harness, target).check.status, "fail");

			const r = harness.update({ target, src: SRC });

			assert.equal(r.hooks.error, null);
			assertHooksCurrent(target);
			assert.equal(hookCheck(harness, target).check.status, "pass");
		});
	});

	describe(`${harness.id} harness: doctor compares hook scripts with the package`, () => {
		it("passes on a current hook set", () => {
			const target = project(harness);
			const { report, check } = hookCheck(harness, target);
			assert.ok(check, "the check is reported");
			assert.equal(check.status, "pass");
			assert.equal(check.detail, undefined);
			assert.equal(report.fail, 0);
			assert.equal(
				report.pass + report.warn + report.fail,
				report.checks.length,
			);
		});

		it("fails on a stale or missing hook, names it and gives the fix", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");
			rmSync(hookPath(target, "log-changes.mjs"));

			const { report, check } = hookCheck(harness, target);

			assert.equal(check.status, "fail");
			assert.ok(report.fail >= 1);
			assert.equal(
				report.pass + report.warn + report.fail,
				report.checks.length,
			);
			const detail = check.detail.join("\n");
			assert.match(detail, /differ:\s+hooks\/guard-bash\.mjs/);
			assert.match(detail, /missing:\s+hooks\/log-changes\.mjs/);
			assert.match(detail, /badi update/);
			assert.doesNotMatch(detail, /_util\.mjs/);
		});

		it("passes again after update", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "_util.mjs"), OLD_UTIL);
			assert.equal(hookCheck(harness, target).check.status, "fail");

			harness.update({ target, src: SRC });

			const { report, check } = hookCheck(harness, target);
			assert.equal(check.status, "pass");
			assert.equal(report.fail, 0);
		});

		it("ignores hook files badi does not ship", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "my-own-hook.mjs"), "// mine\n");
			assert.equal(hookCheck(harness, target).check.status, "pass");
		});

		it("fails on a symlinked hook even when the link target has the shipped bytes", {
			skip: !POSIX,
		}, () => {
			// Node runs a symlinked script from its real location and imports
			// ./_util.mjs from there, so matching bytes behind a link prove
			// nothing about what would execute.
			const target = project(harness);
			const elsewhere = join(target, "elsewhere");
			mkdirSync(elsewhere);
			writeFileSync(
				join(elsewhere, "guard-bash.mjs"),
				shipped("guard-bash.mjs"),
			);
			rmSync(hookPath(target, "guard-bash.mjs"));
			symlinkSync(
				join(elsewhere, "guard-bash.mjs"),
				hookPath(target, "guard-bash.mjs"),
			);

			const { check } = hookCheck(harness, target);

			assert.equal(check.status, "fail");
			assert.match(
				check.detail.join("\n"),
				/symbolic link: hooks\/guard-bash\.mjs/,
			);
		});

		it("fails on a hook path that is not a regular file", () => {
			const target = project(harness);
			rmSync(hookPath(target, "guard-bash.mjs"));
			mkdirSync(hookPath(target, "guard-bash.mjs"));

			const { check } = hookCheck(harness, target);

			assert.equal(check.status, "fail");
			assert.match(
				check.detail.join("\n"),
				/is a directory: hooks\/guard-bash\.mjs/,
			);
		});
	});
}

describe("refreshShippedHooks: a package and a project built for the test", () => {
	const onlyHooks = makeShippedFilter(["hooks"]);

	function fixture() {
		const root = mkTmp();
		const src = join(root, "package", ".claude");
		const dest = join(root, "project", ".claude");
		mkdirSync(join(src, "hooks", "lib"), { recursive: true });
		mkdirSync(join(dest, "hooks"), { recursive: true });
		writeFileSync(join(src, "hooks", "_util.mjs"), "export const v = 2;\n");
		writeFileSync(join(src, "hooks", "a.mjs"), "// a v2\n");
		writeFileSync(join(src, "hooks", "lib", "deep.mjs"), "// deep v2\n");
		// Hook runtime state lives in the same directory and never ships.
		writeFileSync(join(src, "hooks", "__counter"), "7\n");
		writeFileSync(join(dest, "hooks", "_util.mjs"), "export const v = 1;\n");
		writeFileSync(join(dest, "hooks", "a.mjs"), "// a v1\n");
		return { src, dest };
	}

	it("compares shipped files only, in subdirectories too", () => {
		const { src, dest } = fixture();
		const states = Object.fromEntries(
			compareShippedHooks(src, dest, onlyHooks).map((h) => [h.file, h.state]),
		);
		assert.deepEqual(states, {
			"hooks/_util.mjs": "differs",
			"hooks/a.mjs": "differs",
			"hooks/lib/deep.mjs": "missing",
		});
	});

	it("names the backup directory after the local date and time", () => {
		const { src, dest } = fixture();
		const now = new Date(2026, 0, 2, 3, 4, 5);

		const r = refreshShippedHooks({
			src,
			destClaude: dest,
			isShipped: onlyHooks,
			now,
		});

		const dir = join(
			dest,
			"backups",
			"2026-01-02",
			"hooks-before-update-030405",
		);
		assert.equal(r.error, null);
		assert.equal(r.backupDir, dir);
		assert.deepEqual(r.backedUp, ["hooks/_util.mjs", "hooks/a.mjs"]);
		assert.equal(readFileSync(join(dir, "a.mjs"), "utf-8"), "// a v1\n");
		assert.equal(
			readFileSync(join(dest, "hooks", "lib", "deep.mjs"), "utf-8"),
			"// deep v2\n",
		);
		assert.equal(existsSync(join(dest, "hooks", "__counter")), false);
		// Nothing but the hook files is left behind in the hooks directory.
		assert.deepEqual(readdirSync(join(dest, "hooks")).sort(), [
			"_util.mjs",
			"a.mjs",
			"lib",
		]);
	});

	it("a second refresh in the same second does not overwrite the first backup", () => {
		const { src, dest } = fixture();
		const now = new Date(2026, 0, 2, 3, 4, 5);
		const opts = { src, destClaude: dest, isShipped: onlyHooks, now };
		refreshShippedHooks(opts);
		writeFileSync(join(dest, "hooks", "a.mjs"), "// a edited again\n");

		const r = refreshShippedHooks(opts);

		const day = join(dest, "backups", "2026-01-02");
		assert.equal(r.backupDir, join(day, "hooks-before-update-030405-2"));
		assert.equal(
			readFileSync(join(day, "hooks-before-update-030405", "a.mjs"), "utf-8"),
			"// a v1\n",
		);
		assert.equal(
			readFileSync(join(r.backupDir, "a.mjs"), "utf-8"),
			"// a edited again\n",
		);
	});

	it("keeps a .gitignore the project already has in backups/", () => {
		const { src, dest } = fixture();
		mkdirSync(join(dest, "backups"));
		writeFileSync(join(dest, "backups", ".gitignore"), "# project rule\n");

		const r = refreshShippedHooks({
			src,
			destClaude: dest,
			isShipped: onlyHooks,
		});

		assert.equal(r.error, null);
		assert.equal(
			readFileSync(join(dest, "backups", ".gitignore"), "utf-8"),
			"# project rule\n",
		);
	});

	it("creates no backup directory when nothing is overwritten", () => {
		const { src, dest } = fixture();
		rmSync(join(dest, "hooks"), { recursive: true });

		const r = refreshShippedHooks({
			src,
			destClaude: dest,
			isShipped: onlyHooks,
		});

		assert.equal(r.backupDir, null);
		assert.equal(r.refreshed.length, 3);
		assert.equal(existsSync(join(dest, "backups")), false);
	});
});

describe("isHookPath", () => {
	it("matches the hooks directory and what is inside it, nothing else", () => {
		assert.equal(isHookPath("hooks"), true);
		assert.equal(isHookPath(join("hooks", "_util.mjs")), true);
		assert.equal(isHookPath("hooks/lib/deep.mjs"), true);
		assert.equal(isHookPath("hooks-extra/x.mjs"), false);
		assert.equal(isHookPath("settings.json"), false);
		assert.equal(isHookPath(join("commands", "hooks", "x.md")), false);
	});
});
