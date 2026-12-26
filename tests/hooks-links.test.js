// Hooks and symbolic links under <project>/.claude.
//
// The hooks are copied into users' projects and run on their own. A project
// directory can hold symbolic links (git stores them), so whatever a hook
// creates, writes, trims or deletes under .claude has to be reached through
// real directories and be a regular file: through a link the change lands in
// whatever the link names.
//
// A link test builds a throwaway project in which one path is a link into a
// second throwaway directory ("outside"), runs the real hooks with the project
// as working directory and compares the outside directory before and after.
// The tests further down check that the same hooks still do their work in a
// project without links.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	lutimesSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	configDir,
	lineCount,
	logText,
	truncateLog,
} from "../.claude/hooks/_util.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_DIR = join(REPO_ROOT, ".claude", "hooks");
const POSIX = process.platform !== "win32";
const DAY_MS = 86400 * 1000;

// Projects live under <repo>/.hook-sandbox (gitignored), as in
// cli.hooks-node.test.js: backup-before-write skips every path with /tmp/ in
// it, and that is where os.tmpdir() is on Linux.
const SANDBOX_BASE = join(REPO_ROOT, ".hook-sandbox");
mkdirSync(SANDBOX_BASE, { recursive: true });
const SANDBOX = mkdtempSync(join(SANDBOX_BASE, "badi-links-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

function which(name) {
	for (const dir of (process.env.PATH || "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, name);
		try {
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			// keep looking
		}
	}
	return null;
}

// The only program a hook under test can start: git, which the hooks use to
// find the project root. No scheduler and no package manager is reachable.
const BIN = join(SANDBOX, "bin");
mkdirSync(BIN);
if (POSIX) {
	const git = which("git");
	if (git) symlinkSync(git, join(BIN, "git"));
}

function hookEnv(extra = {}) {
	const env = { ...process.env };
	let inherited = "";
	for (const key of Object.keys(env)) {
		if (key.toLowerCase() === "path") {
			// Windows keeps its own spelling of the name; leave one PATH only.
			inherited = env[key];
			delete env[key];
		} else if (key.startsWith("GIT_")) {
			// Set when the tests are started from a git hook. GIT_DIR would send
			// every `git rev-parse` of a hook to the repository the tests run in.
			delete env[key];
		}
	}
	return Object.assign(env, {
		HOME: join(SANDBOX, "home"),
		USERPROFILE: join(SANDBOX, "home"),
		XDG_CONFIG_HOME: join(SANDBOX, "xdg"),
		BADI_STATE_HOME: join(SANDBOX, "state"),
		BADI_NO_UPDATE_NOTIFIER: "1",
		BADI_TELEMETRY: "off",
		// A link to git cannot be made on Windows, which keeps its PATH.
		PATH: POSIX ? BIN : inherited,
		...extra,
	});
}

function write(file, text) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text, "utf-8");
}

function numbered(count, label) {
	const lines = Array.from({ length: count }, (_, i) => `${label} ${i + 1}`);
	return `${lines.join("\n")}\n`;
}

function setAge(path, days, extraMs = 0) {
	const t = new Date(Date.now() - days * DAY_MS + extraMs);
	utimesSync(path, t, t);
}

/**
 * A fresh project, its own git repository on `main`, and a directory next to
 * it that stands for somewhere else on the machine.
 */
function makeProject() {
	const base = mkdtempSync(join(SANDBOX, "case-"));
	const project = join(base, "project");
	const outside = join(base, "outside");
	mkdirSync(project);
	mkdirSync(outside);
	write(join(project, "src.js"), "export const answer = 42;\n");
	if (POSIX) {
		// Gives dependency-audit something to report. Its .npmrc names a
		// registry of its own, which settles the audit before a package manager
		// is looked for, and none is on PATH here. Not on Windows, where PATH
		// cannot be sealed: without a lockfile that hook exits at once.
		write(join(project, "package.json"), '{"name":"fixture"}\n');
		write(join(project, "package-lock.json"), "{}\n");
		write(join(project, ".npmrc"), "registry=https://npm.corp.test/\n");
	}
	const init = spawnSync("git", ["init", "-q", "-b", "main"], {
		cwd: project,
		env: hookEnv(),
		encoding: "utf-8",
	});
	// Without a repository of its own, a hook would take the repository these
	// tests run in for the project root. (No git at all is fine: the hooks
	// then fall back to their working directory.)
	assert.ok(
		init.error?.code === "ENOENT" || existsSync(join(project, ".git")),
		`git init failed in ${project}: ${init.stderr}`,
	);
	return { project, outside, claude: join(project, ".claude") };
}

function runHook(name, stdin, project, { env = {}, preload } = {}) {
	const args = preload ? ["--import", pathToFileURL(preload).href] : [];
	return spawnSync(
		process.execPath,
		[...args, join(HOOKS_DIR, `${name}.mjs`)],
		{
			input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
			encoding: "utf-8",
			timeout: 20000,
			cwd: project,
			env: hookEnv(env),
		},
	);
}

function decisionOf(result) {
	const out = result.stdout.trim();
	return out ? JSON.parse(out).decision : null;
}

/**
 * Every hook, with input that makes it write where it has something to
 * write: all logs, a backup, the block counter, the quality-gate marker, the
 * nominations, the compaction marker and its removal, and session-reset's
 * directory creation, trimming and pruning.
 */
function steps(project) {
	const file = join(project, "src.js");
	return [
		["log-changes", { tool_name: "Edit", tool_input: { file_path: file } }],
		[
			"track-usage",
			{ tool_name: "Bash", tool_input: { command: "badi doctor" } },
		],
		["log-failures", { tool_name: "WebFetch", error: "ECONNREFUSED" }],
		// Both guards log before they answer, and the answer must still come.
		["guard-bash", { tool_input: { command: "git push --force" } }],
		["branch-guard", { tool_input: { command: "git commit -m x" } }],
		["backup-before-write", { tool_input: { file_path: file } }],
		["log-stop-verdict", { decision: "block", reason: "one", learning: "L" }],
		["log-stop-verdict", { decision: "block", reason: "two" }],
		["pre-compact-handoff", {}],
		["post-compact-resume", {}],
		["dependency-audit", {}],
		["session-reset", {}],
		[
			"completeness-gate",
			{
				tool_name: "Write",
				tool_input: { file_path: file, content: "export const x = 1;\n" },
			},
		],
		["inject-active-plan", { prompt: "carry on with the plan" }],
		["skill-router", { prompt: "route this prompt to a skill please" }],
	];
}

/** Run every step in `project`; each hook has to exit 0. */
function sweep(project) {
	const results = {};
	for (const [hook, stdin] of steps(project)) {
		const r = runHook(hook, stdin, project);
		assert.equal(r.status, 0, `${hook} exited ${r.status}: ${r.stderr}`);
		results[hook] = r;
	}
	return results;
}

/**
 * Everything below `dir`, by lstat: the type of each entry, size and digest
 * of each file, target of each link.
 */
function snapshot(dir) {
	const out = {};
	const walk = (current, rel) => {
		for (const name of readdirSync(current).sort()) {
			const p = join(current, name);
			const key = rel ? `${rel}/${name}` : name;
			const st = lstatSync(p);
			if (st.isSymbolicLink()) {
				out[key] = `link to ${readlinkSync(p)}`;
			} else if (st.isDirectory()) {
				out[key] = "dir";
				walk(p, key);
			} else {
				const digest = createHash("sha256").update(readFileSync(p));
				out[key] = `file ${st.size} ${digest.digest("hex").slice(0, 16)}`;
			}
		}
	};
	walk(dir, "");
	return out;
}

function isLink(path) {
	return lstatSync(path).isSymbolicLink();
}

// Every log the hooks keep, each longer than the limit it is trimmed at.
const LOG_LINES = {
	"audit-trail.md": 5200,
	"usage.jsonl": 1100,
	"incident-log.md": 600,
	"failure-log.md": 600,
	"dependency-audit.md": 600,
	"verdicts.jsonl": 20,
};

function fillLogs(dir) {
	for (const [name, count] of Object.entries(LOG_LINES)) {
		write(join(dir, name), numbered(count, name));
	}
}

/**
 * `count` backups spread over three day directories, the first the oldest.
 * By default all of it is over a year old: more files than session-reset
 * keeps, in directories older than backup-before-write keeps.
 */
function fillBackups(dir, count = 60, days = 400) {
	const files = [];
	const dayDirs = ["2020-01-01", "2020-01-02", "2020-01-03"];
	for (let i = 1; i <= count; i++) {
		const name = `f${String(i).padStart(3, "0")}.js.120000.bak`;
		const file = join(dir, dayDirs[i % 3], name);
		write(file, `backup ${i}\n`);
		setAge(file, days, i * 60_000);
		files.push(file);
	}
	for (const d of dayDirs) setAge(join(dir, d), days);
	return files;
}

/** What a project's .claude looks like after some use. */
function fillClaudeDir(dir) {
	fillLogs(join(dir, "logs"));
	fillBackups(join(dir, "backups"));
	write(join(dir, "backups", ".gitignore"), "*\n");
	setAge(join(dir, "backups", ".gitignore"), 500);
	write(join(dir, "hooks", "__counter"), "5\n");
	write(join(dir, "hooks", "quality-gate-active"), "on\n");
	write(join(dir, ".compaction-occurred"), "2020-01-01 00:00:00\n");
	write(join(dir, "knowledge-nominations.md"), "# Nominations\n");
	// No frontmatter: session-reset logs an incident for it.
	write(join(dir, "agents", "plain.md"), "no frontmatter here\n");
}

/** The regular .bak files below `dir` (links are neither listed nor followed). */
function backupFiles(dir) {
	const found = [];
	const walk = (current) => {
		for (const name of readdirSync(current)) {
			const p = join(current, name);
			const st = lstatSync(p);
			if (st.isDirectory()) walk(p);
			else if (st.isFile() && name.endsWith(".bak")) found.push(p);
		}
	};
	walk(dir);
	return found.sort();
}

// ─── A fixed clock for the hook under test ───
// backup-before-write names its directory and its files from the time of
// day. Loaded ahead of the hook, this pins `new Date()` and `Date.now()`, so
// those names are known before the hook runs.
const CLOCK = join(SANDBOX, "fixed-clock.mjs");
writeFileSync(
	CLOCK,
	[
		"const fixed = Number(process.env.BADI_TEST_NOW);",
		"const RealDate = Date;",
		"globalThis.Date = class extends RealDate {",
		"	constructor(...args) {",
		"		if (args.length === 0) super(fixed);",
		"		else super(...args);",
		"	}",
		"	static now() {",
		"		return fixed;",
		"	}",
		"};",
		"",
	].join("\n"),
);
// 23:30:15 UTC, in a zone 14 hours ahead: the local date is the next day.
const CLOCK_ENV = {
	BADI_TEST_NOW: String(Date.UTC(2026, 2, 4, 23, 30, 15)),
	TZ: "Etc/GMT-14",
};

/** The local day and time of day a process with that clock and zone sees. */
function fixedLocalTime() {
	const probe = [
		"const d = new Date();",
		"const p = (n) => String(n).padStart(2, '0');",
		"console.log(JSON.stringify({",
		"	day: [d.getFullYear(), p(d.getMonth() + 1), p(d.getDate())].join('-'),",
		"	stamp: p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()),",
		"	utcDay: d.toISOString().slice(0, 10),",
		"}));",
	].join("\n");
	const r = spawnSync(
		process.execPath,
		["--import", pathToFileURL(CLOCK).href, "-e", probe],
		{ encoding: "utf-8", env: hookEnv(CLOCK_ENV) },
	);
	assert.equal(r.status, 0, r.stderr);
	return JSON.parse(r.stdout);
}

/**
 * The local date and the UTC date of that clock (one name where they agree).
 * A link fixture is placed under both, so it is in the way whichever of the
 * two the hook names its directory from.
 */
function fixedDayNames() {
	const { day, utcDay } = fixedLocalTime();
	return [...new Set([day, utcDay])];
}

describe("hooks and links: a directory under .claude is a link", {
	skip: !POSIX,
}, () => {
	it("the sweep runs every hook there is", () => {
		const shipped = readdirSync(HOOKS_DIR)
			.filter((f) => f.endsWith(".mjs") && f !== "_util.mjs")
			.map((f) => f.slice(0, -".mjs".length))
			.sort();
		const swept = [...new Set(steps("/project").map(([hook]) => hook))];
		assert.deepEqual(swept.sort(), shipped);
	});

	it(".claude: nothing behind it is written, trimmed or deleted", () => {
		const { project, outside, claude } = makeProject();
		fillClaudeDir(outside);
		symlinkSync(outside, claude);
		const before = snapshot(outside);

		const results = sweep(project);

		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(claude));
		// A hook that cannot log still does its job.
		assert.equal(decisionOf(results["guard-bash"]), "block");
		assert.equal(decisionOf(results["branch-guard"]), "block");
	});

	it(".claude/logs: no log is appended to or trimmed, no .gitignore is added", () => {
		const { project, outside, claude } = makeProject();
		fillLogs(outside);
		mkdirSync(claude);
		symlinkSync(outside, join(claude, "logs"));
		const before = snapshot(outside);

		const results = sweep(project);

		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(join(claude, "logs")));
		assert.equal(decisionOf(results["guard-bash"]), "block");
		assert.equal(decisionOf(results["branch-guard"]), "block");
	});

	it(".claude/hooks: the counter and the gate marker behind it stay as they are", () => {
		const { project, outside, claude } = makeProject();
		write(join(outside, "__counter"), "5\n");
		write(join(outside, "quality-gate-active"), "on\n");
		mkdirSync(claude);
		symlinkSync(outside, join(claude, "hooks"));
		const before = snapshot(outside);

		sweep(project);

		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(join(claude, "hooks")));
	});

	it(".claude/backups: no copy, no .gitignore, nothing pruned behind it", () => {
		const { project, outside, claude } = makeProject();
		fillBackups(outside);
		mkdirSync(claude);
		symlinkSync(outside, join(claude, "backups"));
		const before = snapshot(outside);

		sweep(project);

		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(join(claude, "backups")));
	});
});

describe("hooks and links: a file or an entry under .claude is a link", {
	skip: !POSIX,
}, () => {
	it("log files: not appended to, not trimmed, not replaced", () => {
		const { project, outside, claude } = makeProject();
		fillLogs(outside);
		const logs = join(claude, "logs");
		mkdirSync(logs, { recursive: true });
		for (const name of Object.keys(LOG_LINES)) {
			symlinkSync(join(outside, name), join(logs, name));
		}
		// A dangling link where the ignore file goes: nothing may be created
		// at the place it names.
		symlinkSync(join(outside, "ignore-rules"), join(logs, ".gitignore"));
		const before = snapshot(outside);

		sweep(project);

		assert.deepEqual(snapshot(outside), before);
		for (const name of [...Object.keys(LOG_LINES), ".gitignore"]) {
			assert.ok(isLink(join(logs, name)), `${name} is still the link`);
		}
		// Trimming works on a temp file next to the log; none is left behind.
		assert.deepEqual(
			readdirSync(logs).filter((n) => n.includes(".tmp.")),
			[],
		);
	});

	it("the session markers and the nominations file", () => {
		const { project, outside, claude } = makeProject();
		write(join(outside, "marker"), "2020-01-01 00:00:00\n");
		write(join(outside, "counter"), "5\n");
		write(join(outside, "gate"), "on\n");
		write(join(outside, "nominations"), "# Nominations\n");
		mkdirSync(join(claude, "hooks"), { recursive: true });
		const links = {
			[join(claude, ".compaction-occurred")]: "marker",
			[join(claude, "hooks", "__counter")]: "counter",
			[join(claude, "hooks", "quality-gate-active")]: "gate",
			[join(claude, "knowledge-nominations.md")]: "nominations",
		};
		for (const [path, target] of Object.entries(links)) {
			symlinkSync(join(outside, target), path);
		}
		const before = snapshot(outside);

		for (const [hook, stdin] of [
			["pre-compact-handoff", {}],
			["log-stop-verdict", { decision: "block", reason: "one", learning: "L" }],
			["log-stop-verdict", { decision: "block", reason: "two" }],
			["post-compact-resume", {}],
			["session-reset", {}],
		]) {
			const r = runHook(hook, stdin, project);
			assert.equal(r.status, 0, `${hook}: ${r.stderr}`);
		}

		assert.deepEqual(snapshot(outside), before);
		// Not written through, and not removed either: the entry is not a
		// file of this project's.
		for (const path of Object.keys(links)) {
			assert.ok(isLink(path), `${path} is still the link`);
		}
	});

	it("session-reset creates nothing through a dangling link and still does the rest", () => {
		const { project, outside, claude } = makeProject();
		mkdirSync(claude);
		const standard = [
			"logs",
			"agent-memory",
			"backups",
			"skills",
			"workspace",
			"plugins",
		];
		for (const name of standard) {
			symlinkSync(join(outside, `made-${name}`), join(claude, name));
		}
		write(join(claude, "hooks", "__counter"), "3");

		const r = runHook("session-reset", {}, project);

		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(snapshot(outside), {});
		for (const name of standard) assert.ok(isLink(join(claude, name)));
		// The step after the directories ran: a taken name no longer ends the hook.
		assert.ok(!existsSync(join(claude, "hooks", "__counter")));
	});

	it("session-reset does not walk into a linked directory or prune a linked file", () => {
		const { project, outside, claude } = makeProject();
		// 60 files, all older than anything in the project: with the link
		// followed, they are the first to go.
		fillBackups(join(outside, "shared"));
		write(join(outside, "single.bak"), "not a backup of this project\n");
		setAge(join(outside, "single.bak"), 500);
		const backups = join(claude, "backups");
		const own = fillBackups(backups, 55, 3);
		symlinkSync(join(outside, "shared"), join(backups, "shared"));
		symlinkSync(
			join(outside, "single.bak"),
			join(backups, "2020-01-01", "single.bak"),
		);
		const before = snapshot(outside);

		const r = runHook("session-reset", {}, project);

		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(join(backups, "shared")));
		assert.ok(isLink(join(backups, "2020-01-01", "single.bak")));
		// Only the project's own files were counted: 55, so the 5 oldest went.
		assert.deepEqual(backupFiles(backups), own.slice(5).sort());
	});

	it("backup-before-write makes no copy into a day directory that is a link", () => {
		const { project, outside, claude } = makeProject();
		mkdirSync(join(claude, "backups"), { recursive: true });
		// Both dates the directory could be named from are links.
		const days = fixedDayNames();
		for (const day of days) symlinkSync(outside, join(claude, "backups", day));

		const r = runHook(
			"backup-before-write",
			{ tool_input: { file_path: join(project, "src.js") } },
			project,
			{ env: CLOCK_ENV, preload: CLOCK },
		);

		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(snapshot(outside), {});
		for (const day of days) assert.ok(isLink(join(claude, "backups", day)));
	});

	it("backup-before-write does not write through a name that is taken", () => {
		const { project, outside, claude } = makeProject();
		const { day, stamp } = fixedLocalTime();
		const dayDir = join(claude, "backups", day);
		write(join(outside, "victim.txt"), "someone else's file\n");
		// The name the copy would get is a link to a file, the next name a
		// link to nothing; in the directory of either date.
		for (const name of fixedDayNames()) {
			const dir = join(claude, "backups", name);
			mkdirSync(dir, { recursive: true });
			symlinkSync(
				join(outside, "victim.txt"),
				join(dir, `src.js.${stamp}.bak`),
			);
			symlinkSync(
				join(outside, "not-there"),
				join(dir, `src.js.${stamp}-2.bak`),
			);
		}
		const before = snapshot(outside);

		const r = runHook(
			"backup-before-write",
			{ tool_input: { file_path: join(project, "src.js") } },
			project,
			{ env: CLOCK_ENV, preload: CLOCK },
		);

		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(join(dayDir, `src.js.${stamp}.bak`)));
		assert.ok(isLink(join(dayDir, `src.js.${stamp}-2.bak`)));
		const copy = join(dayDir, `src.js.${stamp}-3.bak`);
		assert.ok(lstatSync(copy).isFile());
		assert.equal(readFileSync(copy, "utf-8"), "export const answer = 42;\n");
	});

	it("the 7-day cleanup leaves a linked day entry and what links name alone", () => {
		const { project, outside, claude } = makeProject();
		write(join(outside, "kept.bak"), "behind the link\n");
		setAge(outside, 30);
		const backups = join(claude, "backups");
		// A real old day directory that holds a link: the directory goes, the
		// directory the link names does not go with it.
		write(join(backups, "2020-01-06", "old.js.120000.bak"), "old\n");
		symlinkSync(outside, join(backups, "2020-01-06", "inner"));
		setAge(join(backups, "2020-01-06"), 30);
		// A day entry that is itself a link, as old as the rest.
		const linkedDay = join(backups, "2020-01-05");
		symlinkSync(outside, linkedDay);
		const old = new Date(Date.now() - 30 * DAY_MS);
		lutimesSync(linkedDay, old, old);
		const before = snapshot(outside);

		const r = runHook(
			"backup-before-write",
			{ tool_input: { file_path: join(project, "src.js") } },
			project,
		);

		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(linkedDay));
		assert.ok(!existsSync(join(backups, "2020-01-06")));
		// The hook did get as far as its own work.
		assert.equal(backupFiles(backups).length, 1);
	});
});

describe("hooks without links: the work still gets done", () => {
	it("the sweep writes logs, a backup and the nominations in a plain project", () => {
		const { project, claude } = makeProject();

		const results = sweep(project);

		assert.equal(decisionOf(results["guard-bash"]), "block");
		assert.equal(decisionOf(results["branch-guard"]), "block");
		const logs = readdirSync(join(claude, "logs"));
		for (const name of [
			".gitignore",
			"audit-trail.md",
			"usage.jsonl",
			"failure-log.md",
			"incident-log.md",
			"verdicts.jsonl",
		]) {
			assert.ok(logs.includes(name), `${name} was written`);
		}
		assert.equal(backupFiles(join(claude, "backups")).length, 1);
		assert.ok(existsSync(join(claude, "backups", ".gitignore")));
		assert.match(
			readFileSync(join(claude, "knowledge-nominations.md"), "utf-8"),
			/\| L\n$/,
		);
		for (const d of ["agent-memory", "skills", "workspace", "plugins"]) {
			assert.ok(lstatSync(join(claude, d)).isDirectory(), `${d} was created`);
		}
	});

	it("session-reset keeps the newest 50 backups", () => {
		const { project, claude } = makeProject();
		const files = fillBackups(join(claude, "backups"), 60, 3);

		const r = runHook("session-reset", {}, project);

		assert.equal(r.status, 0, r.stderr);
		// files[0] is the oldest: the first ten go, the other fifty stay.
		assert.deepEqual(
			backupFiles(join(claude, "backups")),
			files.slice(10).sort(),
		);
	});

	it("the pruning never removes .gitignore, however old it is", () => {
		const { project, claude } = makeProject();
		const backups = join(claude, "backups");
		fillBackups(backups, 60, 3);
		const ignore = join(backups, ".gitignore");
		write(ignore, "# project rule\n*\n");
		setAge(ignore, 500);
		// One in a day directory too: not a backup either.
		const nested = join(backups, "2020-01-01", ".gitignore");
		write(nested, "*\n");
		setAge(nested, 500);

		const r = runHook("session-reset", {}, project);

		assert.equal(r.status, 0, r.stderr);
		assert.equal(readFileSync(ignore, "utf-8"), "# project rule\n*\n");
		assert.ok(existsSync(nested));
		assert.equal(backupFiles(backups).length, 50);
	});

	it("session-reset leaves hooks-before-update-* alone", () => {
		const { project, claude } = makeProject();
		const backups = join(claude, "backups");
		const files = fillBackups(backups, 55, 3);
		// Saved by `badi update`, older than every backup: directly under
		// backups/, and inside a day directory where they used to be saved.
		const copies = [
			join(backups, "hooks-before-update-010203", "_util.mjs"),
			join(backups, "hooks-before-update-010203", "session-reset.mjs"),
			join(backups, "hooks-before-update-010203-2", "guard-bash.mjs"),
			join(backups, "2020-01-01", "hooks-before-update-040506", "_util.mjs"),
		];
		for (const copy of copies) {
			write(copy, "// an older hook\n");
			setAge(copy, 500);
		}

		const r = runHook("session-reset", {}, project);

		assert.equal(r.status, 0, r.stderr);
		for (const copy of copies) assert.ok(existsSync(copy), copy);
		// They do not count towards the 50 either.
		assert.deepEqual(backupFiles(backups), files.slice(5).sort());
	});

	it("the 7-day cleanup removes old day directories and nothing else", () => {
		const { project, claude } = makeProject();
		const backups = join(claude, "backups");
		write(join(backups, "2020-01-01", "a.js.120000.bak"), "old\n");
		write(join(backups, "hooks-before-update-010203", "_util.mjs"), "// old\n");
		write(join(backups, "notes", "keep.txt"), "not a day directory\n");
		write(join(backups, "2020-01-02x", "keep.txt"), "not a date\n");
		for (const name of [
			"2020-01-01",
			"hooks-before-update-010203",
			"notes",
			"2020-01-02x",
		]) {
			setAge(join(backups, name), 30);
		}
		// A day directory young enough to stay.
		write(join(backups, "2020-02-02", "b.js.120000.bak"), "recent\n");
		setAge(join(backups, "2020-02-02"), 2);

		const r = runHook(
			"backup-before-write",
			{ tool_input: { file_path: join(project, "src.js") } },
			project,
		);

		assert.equal(r.status, 0, r.stderr);
		assert.ok(!existsSync(join(backups, "2020-01-01")));
		assert.ok(
			existsSync(join(backups, "hooks-before-update-010203", "_util.mjs")),
		);
		assert.ok(existsSync(join(backups, "notes", "keep.txt")));
		assert.ok(existsSync(join(backups, "2020-01-02x", "keep.txt")));
		assert.ok(existsSync(join(backups, "2020-02-02", "b.js.120000.bak")));
	});

	it("logs are appended, kept out of git and trimmed", () => {
		const { project, claude } = makeProject();
		const logs = join(claude, "logs");
		const edit = {
			tool_name: "Edit",
			tool_input: { file_path: join(project, "src.js") },
		};

		assert.equal(runHook("log-changes", edit, project).status, 0);
		assert.equal(runHook("log-changes", edit, project).status, 0);

		const trail = join(logs, "audit-trail.md");
		const lines = readFileSync(trail, "utf-8").split("\n");
		assert.equal(lines.length, 3, "two lines and the final newline");
		assert.match(lines[0], /\| Edit \| .*src\.js$/);
		assert.match(lines[1], /\| Edit \| .*src\.js$/);
		assert.match(readFileSync(join(logs, ".gitignore"), "utf-8"), /^\*$/m);

		writeFileSync(trail, numbered(5200, "entry"));
		assert.equal(runHook("session-reset", {}, project).status, 0);

		const trimmed = readFileSync(trail, "utf-8").split("\n");
		assert.equal(trimmed.length, 2000);
		assert.equal(trimmed.at(-2), "entry 5200", "the newest lines are kept");
		assert.match(
			readFileSync(join(logs, "incident-log.md"), "utf-8"),
			/Log pruned: audit-trail\.md -> 2000 lines/,
		);
		assert.deepEqual(
			readdirSync(logs).filter((n) => n.includes(".tmp.")),
			[],
		);
	});

	it("a backup goes into the directory of the local date, a second one in the same second beside it", () => {
		const { project, claude } = makeProject();
		const { day, stamp, utcDay } = fixedLocalTime();
		// Where the zone is honoured the two dates differ, so a directory
		// named from the UTC date cannot pass for the local one.
		if (POSIX) assert.notEqual(day, utcDay);
		const input = { tool_input: { file_path: join(project, "src.js") } };
		const opts = { env: CLOCK_ENV, preload: CLOCK };

		assert.equal(
			runHook("backup-before-write", input, project, opts).status,
			0,
		);
		writeFileSync(join(project, "src.js"), "export const answer = 43;\n");
		assert.equal(
			runHook("backup-before-write", input, project, opts).status,
			0,
		);

		const backups = join(claude, "backups");
		assert.deepEqual(readdirSync(backups).sort(), [".gitignore", day]);
		assert.deepEqual(readdirSync(join(backups, day)).sort(), [
			`src.js.${stamp}-2.bak`,
			`src.js.${stamp}.bak`,
		]);
		// The first copy was not replaced by the second.
		assert.equal(
			readFileSync(join(backups, day, `src.js.${stamp}.bak`), "utf-8"),
			"export const answer = 42;\n",
		);
		assert.equal(
			readFileSync(join(backups, day, `src.js.${stamp}-2.bak`), "utf-8"),
			"export const answer = 43;\n",
		);
	});

	it("the guards still answer when .claude/logs cannot be a directory", () => {
		const { project, claude } = makeProject();
		write(join(claude, "logs"), "a file where the log directory goes\n");

		const guard = runHook(
			"guard-bash",
			{ tool_input: { command: "git push --force" } },
			project,
		);
		const branch = runHook(
			"branch-guard",
			{ tool_input: { command: "git commit -m x" } },
			project,
		);

		assert.equal(guard.status, 0, guard.stderr);
		assert.equal(decisionOf(guard), "block");
		assert.equal(branch.status, 0, branch.stderr);
		assert.equal(decisionOf(branch), "block");
		assert.equal(
			readFileSync(join(claude, "logs"), "utf-8"),
			"a file where the log directory goes\n",
		);
	});

	it("a file where a standard directory goes does not end session-reset", () => {
		const { project, claude } = makeProject();
		write(join(claude, "skills"), "not a directory\n");
		write(join(claude, "hooks", "__counter"), "3");

		const r = runHook("session-reset", {}, project);

		assert.equal(r.status, 0, r.stderr);
		assert.equal(
			readFileSync(join(claude, "skills"), "utf-8"),
			"not a directory\n",
		);
		assert.ok(!existsSync(join(claude, "hooks", "__counter")));
		assert.ok(lstatSync(join(claude, "plugins")).isDirectory());
	});
});

describe("helpers called directly", () => {
	it("configDir ignores an XDG_CONFIG_HOME that is not absolute", () => {
		const saved = process.env.XDG_CONFIG_HOME;
		const fallback = join(homedir(), ".config", "badi");
		try {
			for (const value of ["relative/dir", ".", "./x", "../x", "~/x", ""]) {
				process.env.XDG_CONFIG_HOME = value;
				assert.equal(configDir("badi"), fallback, JSON.stringify(value));
			}
			delete process.env.XDG_CONFIG_HOME;
			assert.equal(configDir("badi"), fallback);
			process.env.XDG_CONFIG_HOME = join(SANDBOX, "xdg");
			assert.equal(configDir("badi"), join(SANDBOX, "xdg", "badi"));
		} finally {
			if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = saved;
		}
	});

	it("lineCount counts and truncateLog trims a regular log", () => {
		const { claude } = makeProject();
		const log = join(claude, "logs", "direct.md");
		write(log, numbered(30, "row"));

		assert.equal(lineCount(log), 30);
		assert.equal(truncateLog(log, 40, 10), false, "under the limit");
		assert.equal(truncateLog(log, 20, 10), true);

		const kept = readFileSync(log, "utf-8").split("\n");
		assert.equal(kept.length, 10);
		assert.equal(kept.at(-2), "row 30");
		assert.deepEqual(readdirSync(join(claude, "logs")), ["direct.md"]);
		assert.equal(lineCount(join(claude, "logs", "absent.md")), 0);
		assert.equal(truncateLog(join(claude, "logs", "absent.md"), 1, 1), false);
	});

	it("truncateLog also goes by size, and keeps whole lines", () => {
		const { claude } = makeProject();
		const log = join(claude, "logs", "direct.md");
		const row = (i) => `${i} ${"é".repeat(500)}`;
		write(log, `${Array.from({ length: 30 }, (_, i) => row(i)).join("\n")}\n`);

		assert.equal(truncateLog(log, 100, 50, 40_000), false, "under both limits");
		assert.equal(truncateLog(log, 100, 50, 20_000), true);
		const kept = readFileSync(log, "utf-8");
		assert.ok(Buffer.byteLength(kept) <= 10_000);
		const lines = kept.split("\n");
		assert.equal(lines.at(-2), row(29));
		assert.equal(lines[0], row(30 - (lines.length - 1)));
		assert.ok(lines.length > 5);
	});

	it("logText gives one line without control characters, cut to a length", () => {
		assert.equal(logText("a\nb\r\tc"), "a\\nb\\r\\tc");
		assert.equal(
			logText("\u001b[31m\u2028\u202e\u0085"),
			String.raw`\u001b[31m\u2028\u202e\u0085`,
		);
		assert.equal(logText("ğüş – ok"), "ğüş – ok");
		assert.equal(logText("x".repeat(2000)).length, 2000);
		for (const text of ["x".repeat(2001), "\n".repeat(2000), "y".repeat(1e6)]) {
			const line = logText(text);
			assert.equal(line.length, 2000);
			assert.match(line, / \[cut, \d+ characters\]$/);
		}
	});

	it("neither reads a log that is a link or sits behind one", {
		skip: !POSIX,
	}, () => {
		const { outside, claude } = makeProject();
		write(join(outside, "target.md"), numbered(30, "row"));
		write(join(outside, "logs", "inside.md"), numbered(30, "row"));
		mkdirSync(join(claude, "logs"), { recursive: true });
		const linkedFile = join(claude, "logs", "linked.md");
		symlinkSync(join(outside, "target.md"), linkedFile);
		symlinkSync(join(outside, "logs"), join(claude, "elsewhere"));
		const behindLink = join(claude, "elsewhere", "inside.md");
		const before = snapshot(outside);

		assert.equal(lineCount(linkedFile), 0);
		assert.equal(truncateLog(linkedFile, 20, 10), false);
		assert.equal(lineCount(behindLink), 0);
		assert.equal(truncateLog(behindLink, 20, 10), false);

		assert.deepEqual(snapshot(outside), before);
		assert.ok(isLink(linkedFile));
		assert.deepEqual(readdirSync(join(claude, "logs")), ["linked.md"]);
	});
});
