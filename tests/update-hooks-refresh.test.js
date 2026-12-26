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
	chmodSync,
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
import { basename, join, relative, resolve, sep } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { makeShippedFilter } from "../lib/harnesses/_shipped.js";
import claude from "../lib/harnesses/claude.js";
import qwen from "../lib/harnesses/qwen.js";
import {
	checkShippedHooks,
	chmodHookScripts,
	compareShippedHooks,
	isHookPath,
	isHookStampPath,
	readHooksStamp,
	refreshShippedHooks,
	stampInstalledHooks,
} from "../lib/helpers.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const PKG_ROOT = resolve(__dirname, "..");
const SRC = join(PKG_ROOT, ".claude");
const POSIX = process.platform !== "win32";
// Read here rather than taken from the code under test.
const VERSION = JSON.parse(
	readFileSync(join(PKG_ROOT, "package.json"), "utf-8"),
).version;
const STAMP = ".badi-hooks-version";
// A version no badi under test will reach.
const NEWER = "999.0.0";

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
const stampPath = (target) => hookPath(target, STAMP);
const readStamp = (target) => readFileSync(stampPath(target), "utf-8");
const mode = (path) => lstatSync(path).mode & 0o777;
const LINKED =
	"is a symbolic link; badi does not follow links inside a project";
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

// The hook backups of a project: they sit directly under .claude/backups.
function hookBackups(target) {
	const root = join(target, ".claude", "backups");
	if (!existsSync(root)) return [];
	return readdirSync(root)
		.filter((name) => name.startsWith("hooks-before-update-"))
		.sort()
		.map((name) => ({ name, dir: join(root, name) }));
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

function hookCheck(harness, target, src) {
	const report = harness.doctor({ target, ...(src ? { src } : {}) });
	const check = report.checks.find((c) =>
		/hook scripts match the installed badi/i.test(c.label),
	);
	return { report, check };
}

// A package source small enough to read at a glance, for the tests that put
// something into the source that the real package must never hold.
function miniSource({ stamp } = {}) {
	const pkg = mkTmp("badi-hookfresh-src-");
	const src = join(pkg, ".claude");
	mkdirSync(join(src, "hooks"), { recursive: true });
	writeFileSync(join(src, "hooks", "_util.mjs"), "export const v = 2;\n");
	writeFileSync(join(src, "hooks", "guard-bash.mjs"), "// guard v2\n");
	writeFileSync(join(src, "settings.json"), '{"hooks":{}}\n');
	if (stamp) writeFileSync(join(src, "hooks", STAMP), stamp);
	return { pkg, src };
}

it("the package ships a hook set with a shared helper", () => {
	assert.ok(SHIPPED_HOOKS.includes("_util.mjs"));
	assert.ok(SHIPPED_HOOKS.includes("inject-active-plan.mjs"));
	assert.ok(SHIPPED_HOOKS.length >= 10, `only ${SHIPPED_HOOKS.length} hooks`);
});

it("the package source holds no hook version stamp", () => {
	// The stamp belongs to a project. One in the source would ship.
	assert.equal(existsSync(join(SRC, "hooks", STAMP)), false);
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
			assert.deepEqual(r.hooks.notReplaced, []);

			// Directly under backups/, named after the local date and time.
			const backups = hookBackups(target);
			assert.equal(backups.length, 1);
			const named = backups[0].name.match(
				/^hooks-before-update-(\d{4}-\d{2}-\d{2})-\d{6}$/,
			);
			assert.ok(named, backups[0].name);
			assert.ok([dayBefore, dayAfter].includes(named[1]), named[1]);
			assert.equal(r.hooks.backupDir, backups[0].dir);
			assert.deepEqual(readdirSync(join(target, ".claude", "backups")).sort(), [
				".gitignore",
				backups[0].name,
			]);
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
			assert.deepEqual(r.hooks.prunedBackups, []);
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
			assert.match(
				r.hooks.backupDir,
				/backups[/\\]hooks-before-update-\d{4}-\d{2}-\d{2}-\d{6}$/,
			);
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
			const env = { ...process.env };
			// Windows keeps its own spelling of the name; leave one PATH only.
			for (const key of Object.keys(env)) {
				if (key.toLowerCase() === "path") delete env[key];
			}
			const res = spawnSync(
				process.execPath,
				[hookPath(target, "inject-active-plan.mjs")],
				{
					cwd: target,
					input: JSON.stringify({ prompt: "hello" }),
					encoding: "utf-8",
					timeout: 20000,
					env: {
						...env,
						HOME: home,
						USERPROFILE: home,
						BADI_STATE_HOME: join(home, "state"),
						XDG_CONFIG_HOME: join(home, "xdg"),
						BADI_NO_UPDATE_NOTIFIER: "1",
						BADI_TELEMETRY: "off",
						// An empty directory: the hook finds no git, no package
						// manager and no scheduler to ask.
						PATH: mkTmp("badi-hookfresh-bin-"),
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
			assert.equal(r.hooks.stamped, false);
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
			assert.throws(() => harness.update({ target, src: SRC }), {
				code: "LINK",
			});

			assert.equal(check.status, "fail");
			assert.ok(check.detail.includes(`.claude/hooks ${LINKED}`));
			assert.deepEqual(snapshot(target), before);
		});

		it("stops at a .claude/hooks directory that is a link inside the project", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const dot = join(target, ".claude");
			renameSync(join(dot, "hooks"), join(target, "shared-hooks"));
			symlinkSync(join("..", "shared-hooks"), join(dot, "hooks"));
			// Current scripts behind the link do not make it acceptable.
			const { check } = hookCheck(harness, target);
			assert.equal(check.status, "fail");
			assert.ok(check.detail.includes(`.claude/hooks ${LINKED}`));
			assert.match(check.detail.join("\n"), /clear that by hand first/);

			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");
			// Something the plain copy would add before the hooks are looked at.
			rmSync(join(dot, "agents", "auditor.md"));
			const before = snapshot(target);
			for (const force of [false, true]) {
				for (const method of ["install", "update"]) {
					assert.throws(() => harness[method]({ target, src: SRC, force }), {
						code: "LINK",
						message:
							/^\.claude\/hooks is a symbolic link.*Nothing was copied into \.claude\//,
					});
				}
			}
			assert.deepEqual(snapshot(target), before);
		});

		it("stops at a .claude directory that is a link inside the project", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			renameSync(join(target, ".claude"), join(target, "dot-claude"));
			symlinkSync("dot-claude", join(target, ".claude"));
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");
			const before = snapshot(target);

			assert.throws(() => harness.update({ target, src: SRC }), {
				code: "LINK",
				message: /^\.claude is a symbolic link/,
			});

			assert.deepEqual(snapshot(target), before);
		});
	});

	describe(`${harness.id} harness: a hooks directory that leaves the project`, () => {
		// The project's hook directory moved out of the project and linked back:
		// what a refresh did there, it did to someone else's files.
		function hooksLinkedOut(target) {
			const outside = mkTmp("badi-hookfresh-outside-");
			const real = join(outside, "their-hooks");
			renameSync(join(target, ".claude", "hooks"), real);
			symlinkSync(real, join(target, ".claude", "hooks"));
			writeFileSync(join(real, "_util.mjs"), OLD_UTIL);
			rmSync(join(real, "guard-bash.mjs"));
			return { outside, real };
		}

		it("update refuses a .claude/hooks that is a link out of the project and writes nothing there", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const { outside, real } = hooksLinkedOut(target);
			const theirs = join(real, "their-tool.mjs");
			writeFileSync(theirs, "// not badi's\n");
			chmodSync(theirs, 0o600);
			const outsideBefore = snapshot(outside);
			const targetBefore = snapshot(target);

			assert.throws(() => harness.update({ target, src: SRC }), {
				code: "LINK",
				message: /^\.claude\/hooks is a symbolic link/,
			});
			// No shipped file name, staging file or stamp over there, and no
			// copy of their files in this project's backups.
			assert.deepEqual(snapshot(outside), outsideBefore);
			assert.deepEqual(snapshot(target), targetBefore);
			assert.deepEqual(hookBackups(target), []);
			assert.equal(mode(theirs), 0o600);
		});

		it("doctor fails on it and names the directory once", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			hooksLinkedOut(target);

			const { check } = hookCheck(harness, target);

			assert.equal(check.status, "fail");
			const lines = check.detail.filter((l) => l.includes(LINKED));
			assert.deepEqual(lines, [`.claude/hooks ${LINKED}`]);
			assert.match(check.detail.join("\n"), /clear that by hand first/);

			// A stamp over there says nothing about this project.
			writeFileSync(stampPath(target), `${NEWER}\n`);
			assert.equal(hookCheck(harness, target).check.newerBadi, undefined);
		});

		it("update refuses a .claude that is a link out of the project", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const outside = mkTmp("badi-hookfresh-outside-");
			const real = join(outside, "their-claude");
			renameSync(join(target, ".claude"), real);
			symlinkSync(real, join(target, ".claude"));
			writeFileSync(join(real, "hooks", "guard-bash.mjs"), "// stale\n");
			const outsideBefore = snapshot(outside);

			assert.throws(() => harness.update({ target, src: SRC }), {
				code: "LINK",
				message: /^\.claude is a symbolic link/,
			});
			const { check } = hookCheck(harness, target);

			assert.deepEqual(snapshot(outside), outsideBefore);
			assert.equal(check.status, "fail");
			assert.ok(
				check.detail.includes(`.claude ${LINKED}`),
				check.detail.join("\n"),
			);
		});

		it("update refuses a .claude/hooks link that leads nowhere", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const outside = mkTmp("badi-hookfresh-outside-");
			rmSync(join(target, ".claude", "hooks"), { recursive: true });
			symlinkSync(join(outside, "gone"), join(target, ".claude", "hooks"));

			assert.throws(() => harness.update({ target, src: SRC }), {
				code: "LINK",
				message: /^\.claude\/hooks is a symbolic link/,
			});
			assert.deepEqual(readdirSync(outside), []);
		});
	});

	describe(`${harness.id} harness: hook scripts are made executable, nothing else is`, () => {
		for (const method of ["install", "update"]) {
			it(`${method} leaves the mode of a link target and of a directory alone`, {
				skip: !POSIX,
			}, () => {
				const target = project(harness);
				const outside = mkTmp("badi-hookfresh-outside-");
				const theirs = join(outside, "their-script.sh");
				writeFileSync(theirs, "#!/bin/sh\n");
				chmodSync(theirs, 0o600);
				const theirDir = join(outside, "their-dir");
				mkdirSync(theirDir);
				chmodSync(theirDir, 0o700);
				// chmod follows links: each of these names another file.
				symlinkSync(theirs, hookPath(target, "linked.sh"));
				symlinkSync(theirs, hookPath(target, "linked.mjs"));
				symlinkSync(theirDir, hookPath(target, "linked-dir.mjs"));
				mkdirSync(hookPath(target, "dir.mjs"));
				chmodSync(hookPath(target, "dir.mjs"), 0o700);
				// A regular script still gets its bit, shipped or not.
				writeFileSync(hookPath(target, "own.mjs"), "// mine\n");
				chmodSync(hookPath(target, "own.mjs"), 0o644);
				chmodSync(hookPath(target, "guard-bash.mjs"), 0o644);

				harness[method]({ target, src: SRC });

				assert.equal(mode(theirs), 0o600);
				assert.equal(mode(theirDir), 0o700);
				assert.equal(mode(hookPath(target, "dir.mjs")), 0o700);
				assert.equal(mode(hookPath(target, "own.mjs")), 0o755);
				assert.equal(mode(hookPath(target, "guard-bash.mjs")), 0o755);
				assert.equal(readFileSync(theirs, "utf-8"), "#!/bin/sh\n");
			});
		}
	});

	describe(`${harness.id} harness: the stamp says which badi wrote the hook scripts`, () => {
		it("a fresh install writes the version and a newline", () => {
			const target = project(harness);

			assert.ok(lstatSync(stampPath(target)).isFile());
			assert.equal(readStamp(target), `${VERSION}\n`);
			assert.equal(readHooksStamp(join(target, ".claude")), VERSION);
		});

		it("an install that keeps older hook scripts writes no stamp", () => {
			// Without --force an install skips files that exist, so the set is
			// not this badi's and must not be signed as such.
			const target = mkTmp();
			mkdirSync(join(target, ".claude", "hooks"), { recursive: true });
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// older\n");

			harness.install({ target, src: SRC });

			assert.equal(
				readFileSync(hookPath(target, "guard-bash.mjs"), "utf-8"),
				"// older\n",
			);
			assert.equal(existsSync(stampPath(target)), false);
		});

		it("an install with --force overwrites the hook scripts and signs them", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// newer\n");
			writeFileSync(stampPath(target), `${NEWER}\n`);

			harness.install({ target, src: SRC, force: true });

			assertHooksCurrent(target);
			assert.equal(readStamp(target), `${VERSION}\n`);
		});

		it("a refresh that completed writes it, a dry run does not", () => {
			const target = project(harness);
			rmSync(stampPath(target));
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");

			const dry = quietly(() =>
				harness.update({ target, src: SRC, dryRun: true }),
			);
			assert.equal(dry.hooks.stamped, false);
			assert.equal(existsSync(stampPath(target)), false);

			const r = harness.update({ target, src: SRC });
			assert.equal(r.hooks.error, null);
			assert.equal(r.hooks.stamped, true);
			assert.equal(readStamp(target), `${VERSION}\n`);
		});

		it("a refresh that failed writes none", () => {
			const target = project(harness);
			rmSync(stampPath(target));
			rmSync(hookPath(target, "guard-bash.mjs"));
			mkdirSync(hookPath(target, "guard-bash.mjs"));

			const r = harness.update({ target, src: SRC });

			assert.ok(r.hooks.error);
			assert.equal(existsSync(stampPath(target)), false);
		});

		it("a current set gets the stamp when it has none, or a lower one", () => {
			const target = project(harness);
			rmSync(stampPath(target));
			const hooksBefore = snapshot(join(target, ".claude", "hooks"));

			// A dry run of a current set writes nothing either.
			quietly(() => harness.update({ target, src: SRC, dryRun: true }));
			assert.equal(existsSync(stampPath(target)), false);

			const first = harness.update({ target, src: SRC });
			assert.equal(readStamp(target), `${VERSION}\n`);
			assert.equal(first.hooks.stamped, true);
			// The stamp is not a file the update "added" or a hook it refreshed.
			assert.equal(first.copied, 0);
			assert.deepEqual(first.hooks.refreshed, []);
			assert.equal(first.hooks.unchanged, SHIPPED_HOOKS.length);

			writeFileSync(stampPath(target), "0.0.1\n");
			harness.update({ target, src: SRC });
			assert.equal(readStamp(target), `${VERSION}\n`);

			rmSync(stampPath(target));
			assert.deepEqual(snapshot(join(target, ".claude", "hooks")), hooksBefore);
		});

		it("a current set keeps the stamp of a newer badi", () => {
			// Same bytes in both versions: the newer one is still who wrote them.
			const target = project(harness);
			writeFileSync(stampPath(target), `${NEWER}\n`);

			const r = harness.update({ target, src: SRC });

			assert.equal(r.hooks.error, null);
			assert.equal(readStamp(target), `${NEWER}\n`);
			assert.equal(hookCheck(harness, target).check.status, "pass");
		});

		it("update leaves a hook set written by a newer badi alone and says why", () => {
			const target = project(harness);
			const newerGuard = "// guard-bash.mjs as a newer badi ships it\n";
			writeFileSync(hookPath(target, "guard-bash.mjs"), newerGuard);
			rmSync(hookPath(target, "log-changes.mjs"));
			writeFileSync(stampPath(target), `${NEWER}\n`);
			const before = snapshot(target);

			for (const dryRun of [true, false]) {
				const r = quietly(() => harness.update({ target, src: SRC, dryRun }));

				assert.equal(
					r.hooks.error,
					`the hook scripts in this project come from badi ${NEWER}, this is badi ${VERSION}: upgrade badi, or pass --force to install the older set`,
				);
				assert.equal(r.hooks.newerStamp, NEWER);
				assert.deepEqual(r.hooks.refreshed, []);
				assert.equal(r.hooks.backupDir, null);
				assert.deepEqual(snapshot(target), before);
			}
		});

		it("update --force installs the older set over it, saves the newer copies and signs the result", () => {
			const target = project(harness);
			const newerGuard = "// guard-bash.mjs as a newer badi ships it\n";
			writeFileSync(hookPath(target, "guard-bash.mjs"), newerGuard);
			writeFileSync(stampPath(target), `${NEWER}\n`);

			const dry = quietly(() =>
				harness.update({ target, src: SRC, force: true, dryRun: true }),
			);
			assert.equal(dry.hooks.error, null);
			assert.equal(readStamp(target), `${NEWER}\n`);
			assert.equal(
				readFileSync(hookPath(target, "guard-bash.mjs"), "utf-8"),
				newerGuard,
			);

			const r = harness.update({ target, src: SRC, force: true });

			assert.equal(r.hooks.error, null);
			assertHooksCurrent(target);
			assert.equal(readStamp(target), `${VERSION}\n`);
			assert.equal(
				readFileSync(join(r.hooks.backupDir, "guard-bash.mjs"), "utf-8"),
				newerGuard,
			);
			assert.ok(
				r.hooks.notes.includes(
					`--force: the hook scripts of badi ${NEWER} are replaced by the older set of badi ${VERSION}`,
				),
				r.hooks.notes.join("\n"),
			);
			assert.equal(hookCheck(harness, target).check.status, "pass");
		});

		it("doctor says the hook scripts come from a newer badi and that the fix is to upgrade", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// newer\n");
			writeFileSync(stampPath(target), `${NEWER}\n`);

			const { report, check } = hookCheck(harness, target);

			assert.equal(check.status, "fail");
			assert.ok(report.fail >= 1);
			assert.equal(check.newerBadi, NEWER);
			const detail = check.detail.join("\n");
			assert.match(detail, /differ:\s+hooks\/guard-bash\.mjs/);
			assert.ok(
				detail.includes(
					`the hook scripts in this project come from badi ${NEWER}, which is newer than this badi (${VERSION})`,
				),
				detail,
			);
			assert.ok(
				detail.includes(`fix: upgrade badi to ${NEWER} or later`),
				detail,
			);
			// Updating would be the wrong advice: this badi is the older side.
			assert.doesNotMatch(detail, /badi update/);
		});

		it("doctor still points to badi update for a stale set with an older stamp", () => {
			const target = project(harness);
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");
			writeFileSync(stampPath(target), "0.0.1\n");

			const { check } = hookCheck(harness, target);

			assert.equal(check.status, "fail");
			assert.equal(check.newerBadi, undefined);
			const detail = check.detail.join("\n");
			assert.match(detail, /fix: badi update/);
			// The fix names where the previous copies go and how long they stay.
			assert.match(
				detail,
				/\.claude\/backups\/hooks-before-update-<date>-<time>\//,
			);
			assert.match(detail, /kept until five newer hook backups exist/);
		});

		it("a stamp that is a link counts as absent and is replaced, not written through", {
			skip: !POSIX,
		}, () => {
			const target = project(harness);
			const outside = mkTmp("badi-hookfresh-outside-");
			const theirs = join(outside, "version.txt");
			writeFileSync(theirs, `${NEWER}\n`);
			rmSync(stampPath(target));
			symlinkSync(theirs, stampPath(target));
			writeFileSync(hookPath(target, "guard-bash.mjs"), "// stale\n");

			const r = harness.update({ target, src: SRC });

			// Not refused: the version behind the link is not the stamp.
			assert.equal(r.hooks.error, null);
			assertHooksCurrent(target);
			assert.ok(lstatSync(stampPath(target)).isFile());
			assert.equal(readStamp(target), `${VERSION}\n`);
			assert.equal(readFileSync(theirs, "utf-8"), `${NEWER}\n`);
		});

		it("the stamp is not a hook script: not compared, not executable, not counted", () => {
			const target = project(harness);
			harness.update({ target, src: SRC });

			const compared = compareShippedHooks(
				SRC,
				join(target, ".claude"),
				isShipped,
			).map((h) => h.file);
			assert.deepEqual(
				compared,
				SHIPPED_HOOKS.map((name) => `hooks/${name}`),
			);
			if (POSIX) assert.equal(mode(stampPath(target)) & 0o111, 0);
			const { report } = hookCheck(harness, target);
			for (const c of report.checks) {
				assert.doesNotMatch(c.label, /badi-hooks-version/);
				assert.doesNotMatch((c.detail ?? []).join("\n"), /badi-hooks-version/);
			}
			assert.equal(report.fail, 0);
		});

		it("a stamp lying in the package source is never copied into a project", () => {
			const { src } = miniSource({ stamp: `${NEWER}\n` });

			// A fresh install signs with this badi's version, not the file's.
			const fresh = mkTmp();
			harness.install({ target: fresh, src });
			assert.equal(readStamp(fresh), `${VERSION}\n`);
			assert.equal(hookCheck(harness, fresh, src).check.status, "pass");
			assert.deepEqual(
				compareShippedHooks(src, join(fresh, ".claude"), isShipped).map(
					(h) => h.file,
				),
				["hooks/_util.mjs", "hooks/guard-bash.mjs"],
			);

			// Where nothing signs the set, no stamp appears at all.
			const kept = mkTmp();
			mkdirSync(join(kept, ".claude", "hooks"), { recursive: true });
			writeFileSync(hookPath(kept, "guard-bash.mjs"), "// older\n");
			harness.install({ target: kept, src });
			assert.equal(existsSync(stampPath(kept)), false);

			const dry = quietly(() =>
				harness.update({ target: kept, src, dryRun: true }),
			);
			assert.equal(dry.hooks.error, null);
			assert.equal(existsSync(stampPath(kept)), false);

			// Nor does an update that could not refresh the set leave one.
			const stuck = mkTmp();
			mkdirSync(join(stuck, ".claude", "hooks", "guard-bash.mjs"), {
				recursive: true,
			});
			const r = harness.update({ target: stuck, src, force: true });
			assert.match(r.hooks.error, /guard-bash\.mjs is a directory/);
			assert.equal(existsSync(stampPath(stuck)), false);
		});

		it("never writes a stamp into the package's own .claude directory", () => {
			// A source checkout is a badi project too: `badi update` run there
			// has the package's .claude as source and as target.
			const { pkg, src } = miniSource();

			harness.install({ target: pkg, src });
			const r = harness.update({ target: pkg, src });

			assert.equal(r.hooks.error, null);
			assert.equal(r.hooks.stamped, false);
			assert.equal(existsSync(join(src, "hooks", STAMP)), false);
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
		return { root, src, dest };
	}

	// The same set with a hook whose name sorts before the helper's, so that
	// plain name order would move a hook first.
	function fixtureWithEarlyHook() {
		const f = fixture();
		writeFileSync(join(f.src, "hooks", "0-first.mjs"), "// first v2\n");
		writeFileSync(join(f.dest, "hooks", "0-first.mjs"), "// first v1\n");
		return f;
	}

	const read = (dest, ...rel) =>
		readFileSync(join(dest, "hooks", ...rel), "utf-8");

	// A rename step that records the file each call is for and refuses one.
	function renameExcept(refused, calls) {
		return (from, to) => {
			calls.push(basename(to));
			if (basename(to) === refused) {
				throw Object.assign(new Error(`EACCES: permission denied, rename`), {
					code: "EACCES",
				});
			}
			renameSync(from, to);
		};
	}

	const noStagingFiles = (dest) => {
		const left = readdirSync(join(dest, "hooks"), { recursive: true }).filter(
			(name) => String(name).includes(".badi-update-"),
		);
		assert.deepEqual(left, []);
	};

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

	it("names the backup directory after the local date and time, directly under backups/", () => {
		const { src, dest } = fixture();
		const now = new Date(2026, 0, 2, 3, 4, 5);

		const r = refreshShippedHooks({
			src,
			destClaude: dest,
			isShipped: onlyHooks,
			now,
		});

		const dir = join(dest, "backups", "hooks-before-update-2026-01-02-030405");
		assert.equal(r.error, null);
		assert.equal(r.backupDir, dir);
		assert.deepEqual(r.backedUp, ["hooks/_util.mjs", "hooks/a.mjs"]);
		assert.equal(readFileSync(join(dir, "a.mjs"), "utf-8"), "// a v1\n");
		assert.deepEqual(readdirSync(join(dest, "backups")).sort(), [
			".gitignore",
			"hooks-before-update-2026-01-02-030405",
		]);
		assert.equal(read(dest, "lib", "deep.mjs"), "// deep v2\n");
		assert.equal(existsSync(join(dest, "hooks", "__counter")), false);
		// Nothing but the hook files and the stamp is left behind.
		assert.deepEqual(readdirSync(join(dest, "hooks")).sort(), [
			STAMP,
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

		const first = join(
			dest,
			"backups",
			"hooks-before-update-2026-01-02-030405",
		);
		assert.equal(r.backupDir, `${first}-2`);
		assert.equal(readFileSync(join(first, "a.mjs"), "utf-8"), "// a v1\n");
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

	describe("a move that fails stops the refresh", () => {
		it("moves the helper into place before any hook", () => {
			const { src, dest } = fixtureWithEarlyHook();
			const calls = [];

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
				rename: renameExcept(null, calls),
			});

			assert.equal(r.error, null);
			assert.deepEqual(calls, [
				"_util.mjs",
				"0-first.mjs",
				"a.mjs",
				"deep.mjs",
			]);
			assert.deepEqual(r.notReplaced, []);
		});

		it("a helper that cannot be replaced leaves every hook as it was, and the error says so", () => {
			const { src, dest } = fixtureWithEarlyHook();
			const calls = [];

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
				rename: renameExcept("_util.mjs", calls),
			});

			assert.equal(
				r.error,
				"could not replace .claude/hooks/_util.mjs (EACCES); no hook script was replaced",
			);
			assert.deepEqual(r.refreshed, []);
			assert.deepEqual(r.notReplaced, [
				"hooks/0-first.mjs",
				"hooks/_util.mjs",
				"hooks/a.mjs",
				"hooks/lib/deep.mjs",
			]);
			// Nothing was tried after the helper.
			assert.deepEqual([...new Set(calls)], ["_util.mjs"]);
			assert.equal(read(dest, "_util.mjs"), "export const v = 1;\n");
			assert.equal(read(dest, "0-first.mjs"), "// first v1\n");
			assert.equal(read(dest, "a.mjs"), "// a v1\n");
			assert.equal(existsSync(join(dest, "hooks", "lib", "deep.mjs")), false);
			noStagingFiles(dest);
			// A set that was not brought up to date is not signed.
			assert.equal(r.stamped, false);
			assert.equal(existsSync(join(dest, "hooks", STAMP)), false);
		});

		it("a failed rename does not remove the old file first", {
			skip: !POSIX,
		}, () => {
			// Removing and renaming again is the Windows way past a file that is
			// held open. Elsewhere it would only turn a failure into a hole.
			const { src, dest } = fixture();
			const calls = [];

			refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
				rename: renameExcept("_util.mjs", calls),
			});

			assert.deepEqual(calls, ["_util.mjs"]);
		});

		it("a hook that cannot be replaced stops the refresh there and reports both halves", () => {
			const { src, dest } = fixtureWithEarlyHook();
			const calls = [];

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
				rename: renameExcept("a.mjs", calls),
			});

			assert.deepEqual(r.refreshed.map((h) => h.file).sort(), [
				"hooks/0-first.mjs",
				"hooks/_util.mjs",
			]);
			assert.deepEqual(r.notReplaced, ["hooks/a.mjs", "hooks/lib/deep.mjs"]);
			assert.match(
				r.error,
				/^could not replace \.claude\/hooks\/a\.mjs \(EACCES\); replaced before that: /,
			);
			assert.match(r.error, /replaced before that: [^;]*hooks\/_util\.mjs/);
			assert.match(r.error, /replaced before that: [^;]*hooks\/0-first\.mjs/);
			assert.match(
				r.error,
				/; not replaced: \.claude\/hooks\/a\.mjs, \.claude\/hooks\/lib\/deep\.mjs$/,
			);
			assert.ok(!calls.includes("deep.mjs"), "moved on after the failure");
			// New helper, some new hooks, some old: a set that loads.
			assert.equal(read(dest, "_util.mjs"), "export const v = 2;\n");
			assert.equal(read(dest, "0-first.mjs"), "// first v2\n");
			assert.equal(read(dest, "a.mjs"), "// a v1\n");
			assert.equal(existsSync(join(dest, "hooks", "lib", "deep.mjs")), false);
			noStagingFiles(dest);
			assert.equal(existsSync(join(dest, "hooks", STAMP)), false);
			// The copies of what was replaced are there to go back to.
			assert.equal(
				readFileSync(join(r.backupDir, "_util.mjs"), "utf-8"),
				"export const v = 1;\n",
			);
		});

		it("does not say a linked hook was replaced when the refresh stopped before it", {
			skip: !POSIX,
		}, () => {
			const { root, src, dest } = fixture();
			rmSync(join(dest, "hooks", "a.mjs"));
			symlinkSync(join(root, "theirs.mjs"), join(dest, "hooks", "a.mjs"));

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
				rename: renameExcept("_util.mjs", []),
			});

			assert.ok(r.notReplaced.includes("hooks/a.mjs"));
			assert.deepEqual(r.notes, []);
			assert.ok(lstatSync(join(dest, "hooks", "a.mjs")).isSymbolicLink());
		});

		it("on Windows the old helper is put back when the move fails after it was removed", () => {
			const { src, dest } = fixtureWithEarlyHook();
			const calls = [];
			const real = Object.getOwnPropertyDescriptor(process, "platform");
			let r;
			Object.defineProperty(process, "platform", { ...real, value: "win32" });
			try {
				r = refreshShippedHooks({
					src,
					destClaude: dest,
					isShipped: onlyHooks,
					rename: renameExcept("_util.mjs", calls),
				});
			} finally {
				Object.defineProperty(process, "platform", real);
			}

			// Removed, tried again, and still refused.
			assert.deepEqual(calls, ["_util.mjs", "_util.mjs"]);
			assert.match(
				r.error,
				/_util\.mjs \(EACCES\); no hook script was replaced/,
			);
			assert.equal(read(dest, "_util.mjs"), "export const v = 1;\n");
			assert.equal(read(dest, "0-first.mjs"), "// first v1\n");
			assert.equal(read(dest, "a.mjs"), "// a v1\n");
		});

		it("a refresh that cannot stage its files removes the backup it had just written", () => {
			const { src, dest } = fixture();
			// Something that cannot be cleared away sits where a.mjs is staged.
			const inTheWay = join(dest, "hooks", `.a.mjs.badi-update-${process.pid}`);
			mkdirSync(join(inTheWay, "occupied"), { recursive: true });

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
			});

			assert.ok(r.error);
			assert.deepEqual(r.refreshed, []);
			assert.equal(r.backupDir, null);
			assert.equal(read(dest, "_util.mjs"), "export const v = 1;\n");
			assert.equal(read(dest, "a.mjs"), "// a v1\n");
			assert.deepEqual(readdirSync(join(dest, "hooks")).sort(), [
				basename(inTheWay),
				"_util.mjs",
				"a.mjs",
			]);
			assert.deepEqual(
				readdirSync(join(dest, "backups")).filter((n) =>
					n.startsWith("hooks-before-update-"),
				),
				[],
			);
		});

		it("a file where a directory of hook scripts belongs stops the refresh before anything is written", () => {
			const { src, dest } = fixture();
			writeFileSync(join(dest, "hooks", "lib"), "in the way\n");
			const before = snapshot(dest);

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
			});

			assert.equal(r.error, ".claude/hooks/lib is not a directory");
			assert.deepEqual(r.refreshed, []);
			assert.deepEqual(snapshot(dest), before);
		});
	});

	describe("the version stamp", () => {
		const stampOf = (dest) => join(dest, "hooks", STAMP);
		const opts = (f, extra = {}) => ({
			src: f.src,
			destClaude: f.dest,
			isShipped: onlyHooks,
			...extra,
		});

		it("reads one plain version from a small regular file, and nothing else", () => {
			const { dest } = fixture();
			const reads = (content) => {
				writeFileSync(stampOf(dest), content);
				return readHooksStamp(dest);
			};

			assert.equal(readHooksStamp(dest), null, "absent");
			assert.equal(reads("1.2.3\n"), "1.2.3");
			assert.equal(reads("1.2.3"), "1.2.3");
			assert.equal(reads("  10.20.30 \r\n"), "10.20.30");
			// 32 bytes are read, 33 are not.
			assert.equal(reads(`1.2.3${"\n".repeat(27)}`), "1.2.3");
			assert.equal(reads(`1.2.3${"\n".repeat(28)}`), null);
			for (const bad of [
				"",
				"\n",
				"1.2\n",
				"1.2.3.4\n",
				"v1.2.3\n",
				"1.2.3-beta.1\n",
				"1.2.3 extra\n",
				"1.2.3\n4.5.6\n",
				"1.x.3\n",
				"latest\n",
			]) {
				assert.equal(reads(bad), null, JSON.stringify(bad));
			}

			rmSync(stampOf(dest));
			mkdirSync(stampOf(dest));
			assert.equal(readHooksStamp(dest), null, "a directory");
		});

		it("does not read a stamp through a link", { skip: !POSIX }, () => {
			const { root, dest } = fixture();
			writeFileSync(join(root, "elsewhere.txt"), "9.9.9\n");
			symlinkSync(join(root, "elsewhere.txt"), stampOf(dest));

			assert.equal(readHooksStamp(dest), null);
		});

		it("an older badi changes nothing in a set stamped by a newer one", () => {
			const f = fixture();
			// Numerically newer, not alphabetically: 1.10.0 is after 1.9.0.
			writeFileSync(stampOf(f.dest), "1.10.0\n");
			const before = snapshot(f.dest);

			const r = refreshShippedHooks(opts(f, { version: "1.9.0" }));

			assert.equal(
				r.error,
				"the hook scripts in this project come from badi 1.10.0, this is badi 1.9.0: upgrade badi, or pass --force to install the older set",
			);
			assert.equal(r.newerStamp, "1.10.0");
			assert.deepEqual(r.refreshed, []);
			assert.deepEqual(snapshot(f.dest), before);

			const check = checkShippedHooks(f.src, f.dest, onlyHooks, {
				version: "1.9.0",
			});
			assert.equal(check.newerBadi, "1.10.0");
			assert.ok(
				check.detail.includes(
					"fix: upgrade badi to 1.10.0 or later  (npm install -g @fatihkan/badi)",
				),
				check.detail.join("\n"),
			);
			assert.doesNotMatch(check.detail.join("\n"), /badi update/);
		});

		it("--force replaces that set and records the older version", () => {
			const f = fixture();
			writeFileSync(stampOf(f.dest), "1.10.0\n");

			const r = refreshShippedHooks(opts(f, { version: "1.9.0", force: true }));

			assert.equal(r.error, null);
			assert.equal(r.newerStamp, "1.10.0");
			assert.equal(read(f.dest, "a.mjs"), "// a v2\n");
			assert.equal(readFileSync(stampOf(f.dest), "utf-8"), "1.9.0\n");
		});

		it("a set stamped by the same or an older badi is refreshed and re-stamped", () => {
			for (const stamp of ["1.9.0\n", "1.8.7\n", "not a version\n"]) {
				const f = fixture();
				writeFileSync(stampOf(f.dest), stamp);

				const r = refreshShippedHooks(opts(f, { version: "1.9.0" }));

				assert.equal(r.error, null, stamp);
				assert.equal(r.newerStamp, null, stamp);
				assert.equal(read(f.dest, "a.mjs"), "// a v2\n");
				assert.equal(readFileSync(stampOf(f.dest), "utf-8"), "1.9.0\n");
			}
		});

		it("a stamp in the package source is neither compared nor copied", () => {
			const f = fixture();
			writeFileSync(join(f.src, "hooks", STAMP), "9.9.9\n");

			const files = compareShippedHooks(f.src, f.dest, onlyHooks).map(
				(h) => h.file,
			);
			assert.deepEqual(files, [
				"hooks/_util.mjs",
				"hooks/a.mjs",
				"hooks/lib/deep.mjs",
			]);

			const dry = refreshShippedHooks(opts(f, { dryRun: true }));
			assert.equal(dry.refreshed.length, 3);
			assert.equal(existsSync(stampOf(f.dest)), false);

			const r = refreshShippedHooks(opts(f, { version: "1.9.0" }));
			assert.equal(r.refreshed.length, 3);
			assert.equal(readFileSync(stampOf(f.dest), "utf-8"), "1.9.0\n");
			assert.equal(isHookStampPath(`hooks/${STAMP}`), true);
			assert.equal(isHookStampPath(join("hooks", STAMP)), true);
			assert.equal(isHookStampPath(`hooks/lib/${STAMP}`), false);
			assert.equal(isHookStampPath("hooks/_util.mjs"), false);
		});

		it("is not written when the project's .claude is the package's own", () => {
			const f = fixture();

			const r = refreshShippedHooks({
				src: f.src,
				destClaude: f.src,
				isShipped: onlyHooks,
			});
			const installed = stampInstalledHooks({
				src: f.src,
				destClaude: f.src,
				isShipped: onlyHooks,
				force: true,
			});

			assert.equal(r.error, null);
			assert.equal(r.unchanged, 3);
			assert.equal(r.stamped, false);
			assert.equal(installed, false);
			assert.equal(existsSync(join(f.src, "hooks", STAMP)), false);
		});

		it("is not written into the package through another name for the same directory", {
			skip: !POSIX,
		}, () => {
			const f = fixture();
			// The package reached through a link to its root...
			symlinkSync(join(f.root, "package"), join(f.root, "alias"));
			const viaAlias = refreshShippedHooks({
				src: f.src,
				destClaude: join(f.root, "alias", ".claude"),
				isShipped: onlyHooks,
			});
			// ...and a project whose hooks directory is a link to the package's:
			// refused as any link.
			const app = join(f.root, "app");
			mkdirSync(join(app, ".claude"), { recursive: true });
			renameSync(join(f.root, "package"), join(app, "vendor"));
			symlinkSync(
				join("..", "vendor", ".claude", "hooks"),
				join(app, ".claude", "hooks"),
			);
			const src = join(app, "vendor", ".claude");
			const viaHooks = refreshShippedHooks({
				src,
				destClaude: join(app, ".claude"),
				isShipped: onlyHooks,
			});

			assert.equal(viaAlias.error, null);
			assert.equal(viaAlias.unchanged, 3);
			assert.equal(viaAlias.stamped, false);
			assert.equal(viaHooks.error, `.claude/hooks ${LINKED}`);
			assert.equal(viaHooks.stamped, false);
			assert.equal(existsSync(join(src, "hooks", STAMP)), false);
		});

		it("reports a stamp it could not write without failing the refresh", () => {
			const f = fixture();
			// A directory cannot be renamed over.
			mkdirSync(join(stampOf(f.dest), "occupied"), { recursive: true });

			const r = refreshShippedHooks(opts(f));

			assert.equal(r.error, null);
			assert.equal(r.stamped, false);
			assert.equal(read(f.dest, "a.mjs"), "// a v2\n");
			assert.match(
				r.notes.join("\n"),
				/could not record the hook version in \.claude\/hooks\/\.badi-hooks-version/,
			);
			assert.deepEqual(readdirSync(stampOf(f.dest)), ["occupied"]);
			noStagingFiles(f.dest);
		});
	});

	describe("a directory on the way that is a link", () => {
		it("blocks every hook below a .claude/hooks linked out of the project", {
			skip: !POSIX,
		}, () => {
			const { root, src, dest } = fixture();
			const outside = join(root, "outside-hooks");
			renameSync(join(dest, "hooks"), outside);
			symlinkSync(outside, join(dest, "hooks"));

			const all = compareShippedHooks(src, dest, onlyHooks);

			assert.equal(all.length, 3);
			for (const h of all) {
				assert.equal(h.state, "blocked", h.file);
				assert.equal(h.reason, LINKED);
				assert.equal(h.at, ".claude/hooks");
			}
		});

		it("names the linked directory itself when it is deeper", {
			skip: !POSIX,
		}, () => {
			const { root, src, dest } = fixture();
			mkdirSync(join(root, "outside-lib"));
			symlinkSync(join(root, "outside-lib"), join(dest, "hooks", "lib"));

			const blocked = compareShippedHooks(src, dest, onlyHooks).filter(
				(h) => h.state === "blocked",
			);
			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
			});

			assert.deepEqual(
				blocked.map((h) => [h.file, h.at]),
				[["hooks/lib/deep.mjs", ".claude/hooks/lib"]],
			);
			assert.equal(r.error, `.claude/hooks/lib ${LINKED}`);
			assert.deepEqual(readdirSync(join(root, "outside-lib")), []);
			assert.equal(read(dest, "a.mjs"), "// a v1\n");
		});

		it("does not follow a link to the directory that holds the project", {
			skip: !POSIX,
		}, () => {
			const { root, src, dest } = fixture();
			rmSync(join(dest, "hooks"), { recursive: true });
			// .claude/hooks -> .claude/../.. : one level above the project.
			symlinkSync(join("..", ".."), join(dest, "hooks"));
			const before = readdirSync(root).sort();

			const r = refreshShippedHooks({
				src,
				destClaude: dest,
				isShipped: onlyHooks,
			});

			assert.equal(r.error, `.claude/hooks ${LINKED}`);
			assert.deepEqual(readdirSync(root).sort(), before);
		});

		it("chmod is not carried into a hooks directory outside the project", {
			skip: !POSIX,
		}, () => {
			const { root, dest } = fixture();
			const outside = join(root, "outside-hooks");
			renameSync(join(dest, "hooks"), outside);
			symlinkSync(outside, join(dest, "hooks"));
			chmodSync(join(outside, "a.mjs"), 0o600);

			chmodHookScripts(dest);

			assert.equal(mode(join(outside, "a.mjs")), 0o600);
			assert.equal(readlinkSync(join(dest, "hooks")), outside);
		});
	});

	describe("hook backups are kept until five newer ones exist", () => {
		const NAME = "hooks-before-update-";
		const backupsOf = (dest) => join(dest, "backups");
		const listed = (dest) =>
			readdirSync(backupsOf(dest))
				.filter((n) => n.startsWith(NAME))
				.sort();
		// An earlier backup, as an update on that day and time left it.
		function earlier(dest, suffix) {
			const dir = join(backupsOf(dest), `${NAME}${suffix}`);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "a.mjs"), `// saved ${suffix}\n`);
			return dir;
		}
		const at = (f, now, extra = {}) =>
			refreshShippedHooks({
				src: f.src,
				destClaude: f.dest,
				isShipped: onlyHooks,
				now,
				...extra,
			});

		it("removes the oldest directories beyond the newest five, and says which", () => {
			const f = fixture();
			for (const day of ["01", "02", "03", "04", "05", "06"]) {
				earlier(f.dest, `2025-12-${day}-101010`);
			}

			const r = at(f, new Date(2026, 0, 2, 3, 4, 5));

			assert.equal(r.error, null);
			assert.deepEqual(r.prunedBackups, [
				`${NAME}2025-12-01-101010`,
				`${NAME}2025-12-02-101010`,
			]);
			assert.deepEqual(listed(f.dest), [
				`${NAME}2025-12-03-101010`,
				`${NAME}2025-12-04-101010`,
				`${NAME}2025-12-05-101010`,
				`${NAME}2025-12-06-101010`,
				`${NAME}2026-01-02-030405`,
			]);
			assert.equal(
				readFileSync(join(r.backupDir, "a.mjs"), "utf-8"),
				"// a v1\n",
			);
		});

		it("leaves alone everything that is not one of its own directories", () => {
			const f = fixture();
			const root = backupsOf(f.dest);
			for (const day of ["03", "04", "05", "06", "07"]) {
				earlier(f.dest, `2025-12-${day}-101010`);
			}
			// Older than all of them by name, and none of them a hook backup
			// directory written by update.
			mkdirSync(join(root, "2025-01-01"));
			writeFileSync(join(root, "2025-01-01", "x.js.101010.bak"), "edit\n");
			writeFileSync(join(root, `${NAME}2025-01-02-101010`), "a file\n");
			earlier(f.dest, "2025-01-03-101010-mine");
			earlier(f.dest, "keep");
			earlier(f.dest, "2025-01-04");
			const before = snapshot(root);

			const r = at(f, new Date(2026, 0, 2, 3, 4, 5));

			assert.deepEqual(r.prunedBackups, [`${NAME}2025-12-03-101010`]);
			const after = snapshot(root);
			for (const [rel, body] of Object.entries(before)) {
				if (rel.startsWith(`${NAME}2025-12-03-101010`)) continue;
				assert.equal(after[rel], body, rel);
			}
			assert.equal(existsSync(join(root, `${NAME}2025-12-03-101010`)), false);
		});

		it("neither counts nor follows a link with a backup's name", {
			skip: !POSIX,
		}, () => {
			const f = fixture();
			const root = backupsOf(f.dest);
			const outside = join(f.root, "outside");
			mkdirSync(outside);
			writeFileSync(join(outside, "keep.txt"), "theirs\n");
			for (const day of ["03", "04", "05", "06", "07"]) {
				earlier(f.dest, `2025-12-${day}-101010`);
			}
			// The oldest name of all is a link, and the directory that is
			// removed holds a link too.
			symlinkSync(outside, join(root, `${NAME}2025-01-01-101010`));
			symlinkSync(outside, join(root, `${NAME}2025-12-03-101010`, "out"));

			const r = at(f, new Date(2026, 0, 2, 3, 4, 5));

			assert.deepEqual(r.prunedBackups, [`${NAME}2025-12-03-101010`]);
			assert.ok(
				lstatSync(join(root, `${NAME}2025-01-01-101010`)).isSymbolicLink(),
			);
			assert.deepEqual(readdirSync(outside), ["keep.txt"]);
			assert.equal(
				readFileSync(join(outside, "keep.txt"), "utf-8"),
				"theirs\n",
			);
		});

		it("orders updates of the same second by their counter", () => {
			const f = fixture();
			const base = "2025-12-01-101010";
			for (const suffix of ["", "-2", "-3", "-9", "-10", "-11"]) {
				earlier(f.dest, `${base}${suffix}`);
			}

			const r = at(f, new Date(2026, 0, 2, 3, 4, 5));

			// As text "-10" sorts before "-2"; as a counter it is the later one.
			assert.deepEqual(r.prunedBackups, [`${NAME}${base}`, `${NAME}${base}-2`]);
			assert.deepEqual(listed(f.dest), [
				`${NAME}${base}-10`,
				`${NAME}${base}-11`,
				`${NAME}${base}-3`,
				`${NAME}${base}-9`,
				`${NAME}2026-01-02-030405`,
			]);
		});

		it("never removes the backup it has just written, whatever the clock says", () => {
			const f = fixture();
			for (const day of ["01", "02", "03", "04", "05"]) {
				earlier(f.dest, `2027-06-${day}-101010`);
			}

			const r = at(f, new Date(2026, 0, 2, 3, 4, 5));

			assert.deepEqual(r.prunedBackups, []);
			assert.equal(
				readFileSync(join(r.backupDir, "a.mjs"), "utf-8"),
				"// a v1\n",
			);
			assert.equal(listed(f.dest).length, 6);
		});

		it("removes nothing on a dry run, or when the refresh saved no copies", () => {
			const f = fixture();
			for (const day of ["01", "02", "03", "04", "05", "06", "07"]) {
				earlier(f.dest, `2025-12-${day}-101010`);
			}
			const before = listed(f.dest);

			const dry = at(f, new Date(2026, 0, 2, 3, 4, 5), { dryRun: true });
			assert.deepEqual(dry.prunedBackups, []);
			assert.deepEqual(listed(f.dest), before);

			// Only missing files: nothing is overwritten, so nothing is saved.
			rmSync(join(f.dest, "hooks"), { recursive: true });
			const r = at(f, new Date(2026, 0, 2, 3, 4, 5));
			assert.equal(r.error, null);
			assert.equal(r.backupDir, null);
			assert.deepEqual(r.prunedBackups, []);
			assert.deepEqual(listed(f.dest), before);
		});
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
