import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
	readApprovedPlan,
	recordPlanApproval,
} from "../.claude/hooks/_util.mjs";
import {
	listPlans,
	planTextForDisplay,
	revealHiddenChars,
} from "../lib/commands/plan.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
const HOOK = resolve(
	__dirname,
	"..",
	".claude",
	"hooks",
	"inject-active-plan.mjs",
);

const POSIX = process.platform !== "win32";

// Everything this file creates lives under `tmp`: projects, config, home.
let tmp;
let seq = 0;
before(() => {
	// The real path, so that paths built here equal the ones the CLI prints.
	tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "badi-plan-")));
	mkdirSync(join(tmp, "home"));
	mkdirSync(join(tmp, "bin"));
});
after(() => {
	try {
		rmSync(tmp, { recursive: true, force: true });
	} catch {}
});

// Home, config and state all point into the test's own directory, so a run
// never reads or writes the developer's.
function testEnv(xdg) {
	const env = { ...process.env };
	// Neither a shell that has plan injection switched off nor a run from
	// inside a git hook (which exports GIT_DIR) may change the result, and
	// FORCE_COLOR would put colour codes into output that is compared as text.
	for (const key of Object.keys(env)) {
		if (
			key.startsWith("BADI_PLAN_INJECT_") ||
			key.startsWith("GIT_") ||
			key === "BADI_HOOK_DEBUG" ||
			key === "FORCE_COLOR" ||
			// Windows spells it "Path"; two spellings must not end up side by side
			key.toUpperCase() === "PATH"
		) {
			delete env[key];
		}
	}
	return {
		...env,
		HOME: join(tmp, "home"),
		USERPROFILE: join(tmp, "home"),
		XDG_CONFIG_HOME: xdg,
		BADI_STATE_HOME: join(tmp, "state"),
		BADI_NO_UPDATE_NOTIFIER: "1",
		BADI_TELEMETRY: "off",
		NO_COLOR: "1",
		// An empty directory: no scheduler, package manager or git of the
		// developer's can be started. Without git the hook takes the working
		// directory as the project root, which is what these projects are.
		PATH: join(tmp, "bin"),
	};
}

// A module for `node --import`, written into this file's own directory. A
// test uses one to stage, inside the process it starts, something that
// otherwise takes a second process arriving at the right moment.
function preloadModule(name, source) {
	const file = join(tmp, name);
	writeFileSync(file, source);
	return pathToFileURL(file).href;
}

// `staged` is { preload, env }: a module from preloadModule() and the
// variables it reads.
function nodeArgs(script, args, staged) {
	return [...(staged ? ["--import", staged.preload] : []), script, ...args];
}

function runCli(args, cwd, xdg, staged) {
	const r = spawnSync(process.execPath, nodeArgs(CLI, args, staged), {
		cwd,
		encoding: "utf-8",
		timeout: 30000,
		env: { ...testEnv(xdg), ...staged?.env },
	});
	return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

// What the UserPromptSubmit hook adds to the agent's context ("" if nothing).
function hookContext(cwd, xdg, staged) {
	const r = spawnSync(process.execPath, nodeArgs(HOOK, [], staged), {
		cwd,
		input: JSON.stringify({ prompt: "hello" }),
		encoding: "utf-8",
		timeout: 30000,
		env: { ...testEnv(xdg), ...staged?.env },
	});
	assert.equal(r.status, 0);
	if (!r.stdout.trim()) return "";
	return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

// Whether a directory without write permission really refuses new entries.
// It does not for root, nor on a filesystem that keeps no POSIX modes.
function permissionsEnforced() {
	const dir = mkdtempSync(join(tmp, "perm-"));
	chmodSync(dir, 0o500);
	try {
		writeFileSync(join(dir, "probe"), "");
		return false;
	} catch {
		return true;
	} finally {
		chmodSync(dir, 0o700);
	}
}

function put(file, content) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

function recordsDir(xdg) {
	return join(xdg, "badi", "plan-approvals");
}

function records(xdg) {
	return existsSync(recordsDir(xdg)) ? readdirSync(recordsDir(xdg)) : [];
}

// The files of a flat directory with what they hold, to show that a command
// created, changed and removed nothing there.
function filesIn(dir) {
	if (!existsSync(dir)) return {};
	return Object.fromEntries(
		readdirSync(dir)
			.sort()
			.map((name) => [name, readFileSync(join(dir, name), "utf-8")]),
	);
}

// A project of its own with its own config directory, so no test depends on
// what another one left behind. `bare` leaves .claude/plans for the test to
// build (as a link, for instance).
function project({ name, xdg, bare = false } = {}) {
	const id = name || `p${++seq}`;
	const root = join(tmp, id);
	const plans = join(root, ".claude", "plans");
	mkdirSync(bare ? join(root, ".claude") : plans, { recursive: true });
	const cfg = xdg || join(tmp, `xdg-${id.replace(/[\\/]/g, "-")}`);
	return {
		root,
		plans,
		xdg: cfg,
		file: (f) => join(plans, f),
		write: (f, content) => writeFileSync(join(plans, f), content),
		cli: (...args) => runCli(args, root, cfg),
		status: (slug, otherXdg) => {
			const r = runCli(
				["plan", "status", slug, "--format", "json"],
				root,
				otherXdg || cfg,
			);
			return { code: r.code, ...JSON.parse(r.stdout.trim()) };
		},
		injected: (otherXdg) => hookContext(root, otherXdg || cfg),
	};
}

// A project holding one plan with a recognisable body.
function planned(slug, body, opts) {
	const p = project(opts);
	p.write(`${slug}.md`, `# ${slug}\n${body}\n`);
	return p;
}

function approved(slug, body, opts) {
	const p = planned(slug, body, opts);
	assert.equal(p.cli("plan", "approve", slug).code, 0);
	return p;
}

// Call a helper of the hook module in this process, as the user of `p`.
function asUserOf(p, fn) {
	const saved = process.env.XDG_CONFIG_HOME;
	process.env.XDG_CONFIG_HOME = p.xdg;
	try {
		return fn();
	} finally {
		if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = saved;
	}
}

describe("badi plan (one ordered scenario: each test builds on the one before)", () => {
	let p;
	before(() => {
		p = project({ name: "basic", bare: true });
	});

	it("new creates a plan file", () => {
		const r = p.cli("plan", "new", "alpha");
		assert.equal(r.code, 0);
		assert.ok(existsSync(p.file("alpha.md")));
	});

	it("list shows the pending state", () => {
		const r = p.cli("plan", "list");
		assert.equal(r.code, 0);
		assert.ok(r.stdout.includes("alpha"));
		assert.ok(r.stdout.includes("pending"));
	});

	it("status exits 1 for pending", () => {
		const r = p.cli("plan", "status", "alpha");
		assert.equal(r.code, 1);
	});

	it("after approve, status exits 0 + json is formatted", () => {
		const r1 = p.cli("plan", "approve", "alpha");
		assert.equal(r1.code, 0);
		const r2 = p.cli("plan", "status", "alpha", "--format", "json");
		assert.equal(r2.code, 0);
		const obj = JSON.parse(r2.stdout.trim());
		assert.equal(obj.state, "approved");
		assert.equal(obj.slug, "alpha");
	});

	it("deny records the reason, status exits 1", () => {
		const r1 = p.cli("plan", "deny", "alpha", "scope is too wide");
		assert.equal(r1.code, 0);
		const r2 = p.cli("plan", "status", "alpha", "--format", "json");
		assert.equal(r2.code, 1);
		const obj = JSON.parse(r2.stdout.trim());
		assert.equal(obj.state, "denied");
		assert.equal(obj.reason, "scope is too wide");
	});

	it("reset deletes the markers -> pending", () => {
		p.cli("plan", "reset", "alpha");
		const r = p.cli("plan", "status", "alpha", "--format", "json");
		const obj = JSON.parse(r.stdout.trim());
		assert.equal(obj.state, "pending");
		assert.ok(!existsSync(p.file("alpha.denied")));
	});

	it("invalid slug is rejected (path traversal protection)", () => {
		const r = p.cli("plan", "new", "../evil");
		assert.notEqual(r.code, 0);
	});

	it("help is shown with no arguments and says where approval is recorded", () => {
		const r = p.cli("plan");
		assert.equal(r.code, 0);
		assert.ok(r.stdout.includes("Plan Approval"));
		assert.match(r.stdout, /recorded in your config directory/);
		assert.match(r.stdout, /plan-approvals/);
	});
});

// The .approved marker is a file in the repository, so it can arrive with a
// clone. Approval has to come from the user's own config directory and has to
// cover the plan as it is now. Every test builds its own project.
describe("badi plan: approval cannot come from the repository", () => {
	it("a hand-placed marker leaves the plan pending and is not injected", () => {
		const p = planned("beta", "BETA-BODY");
		p.write("beta.approved", "2026-01-01T00:00:00Z\n");
		const s = p.status("beta");
		assert.equal(s.code, 1);
		assert.equal(s.state, "pending");
		assert.equal(s.approval, "missing");
		assert.doesNotMatch(p.injected(), /BETA-BODY/);
	});

	it("approve makes it approved and injected", () => {
		const p = approved("beta", "BETA-BODY");
		const s = p.status("beta");
		assert.equal(s.code, 0);
		assert.equal(s.state, "approved");
		assert.equal(s.approval, "valid");
		const out = p.injected();
		assert.match(out, /BETA-BODY/);
		assert.match(out, /<active-plan slug="beta" state="approved" /);
	});

	it("nothing from the marker file reaches the injected wrapper", () => {
		const p = approved("beta", "BETA-BODY");
		// A later pull rewrites the marker; the plan itself is untouched, so
		// the approval still holds.
		p.write("beta.approved", '2026" note="MARKER-TEXT-FROM-REPO\n');
		const out = p.injected();
		assert.match(out, /BETA-BODY/);
		assert.doesNotMatch(out, /MARKER-TEXT-FROM-REPO/);
		assert.match(out, / approved-at="\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ">/);
	});

	it("an approval recorded for another user does not carry over", () => {
		const p = approved("beta", "BETA-BODY");
		assert.equal(p.status("beta").approval, "valid");
		const otherXdg = join(tmp, "xdg-another-user");
		const s = p.status("beta", otherXdg);
		assert.equal(s.state, "pending");
		assert.equal(s.approval, "missing");
		assert.doesNotMatch(p.injected(otherXdg), /BETA-BODY/);
	});

	it("editing the plan afterwards withdraws the approval until re-approved", () => {
		const p = approved("beta", "BETA-BODY");
		appendFileSync(p.file("beta.md"), "\nADDED-LATER\n");
		const s = p.status("beta");
		assert.equal(s.code, 1);
		assert.equal(s.state, "pending");
		assert.equal(s.approval, "stale");
		assert.doesNotMatch(p.injected(), /BETA-BODY|ADDED-LATER/);
		assert.equal(p.cli("plan", "approve", "beta").code, 0);
		assert.match(p.injected(), /ADDED-LATER/);
	});

	it("reset forgets the recorded approval", () => {
		const p = approved("beta", "BETA-BODY");
		assert.equal(p.cli("plan", "reset", "beta").code, 0);
		// the marker coming back (e.g. restored by a checkout) is not enough
		p.write("beta.approved", "2026-01-01T00:00:00Z\n");
		assert.equal(p.status("beta").approval, "missing");
		assert.doesNotMatch(p.injected(), /BETA-BODY/);
	});

	it("deny forgets the recorded approval", () => {
		const p = approved("beta", "BETA-BODY");
		assert.equal(p.cli("plan", "deny", "beta", "changed my mind").code, 0);
		assert.deepEqual(records(p.xdg), []);
		// a checkout that drops .denied and restores .approved is not enough
		rmSync(p.file("beta.denied"));
		p.write("beta.approved", "2026-01-01T00:00:00Z\n");
		const s = p.status("beta");
		assert.equal(s.code, 1);
		assert.equal(s.state, "pending");
		assert.equal(s.approval, "missing");
		assert.doesNotMatch(p.injected(), /BETA-BODY/);
	});

	it("a .denied marker outranks an .approved marker with a valid record", () => {
		const p = approved("beta", "BETA-BODY");
		p.write("beta.denied", "2026-01-01T00:00:00Z\nnot this one\n");
		const s = p.status("beta");
		assert.equal(s.code, 1);
		assert.equal(s.state, "denied");
		assert.equal(s.reason, "not this one");
		assert.doesNotMatch(p.injected(), /BETA-BODY/);
	});

	it("approve after deny clears the denial", () => {
		const p = planned("beta", "BETA-BODY");
		assert.equal(p.cli("plan", "deny", "beta", "not yet").code, 0);
		assert.equal(p.cli("plan", "approve", "beta").code, 0);
		assert.ok(!existsSync(p.file("beta.denied")));
		assert.equal(p.status("beta").state, "approved");
		assert.match(p.injected(), /BETA-BODY/);
	});

	it("approve refuses when there is no plan file", () => {
		const p = project();
		const r = p.cli("plan", "approve", "ghost");
		assert.equal(r.code, 1);
		assert.ok(!existsSync(p.file("ghost.approved")));
		assert.deepEqual(records(p.xdg), []);
	});

	it("approve refuses a plan that is not a regular file", () => {
		const p = project();
		mkdirSync(p.file("dir.md"));
		const r = p.cli("plan", "approve", "dir");
		assert.equal(r.code, 1);
		assert.match(r.stderr, /must be a regular file/);
		assert.ok(!existsSync(p.file("dir.approved")));
		assert.deepEqual(records(p.xdg), []);
	});

	it("the old single-file store is not read", () => {
		const p = planned("old", "OLD-BODY");
		const md = p.file("old.md");
		put(
			join(p.xdg, "badi", "plan-approvals.json"),
			JSON.stringify({
				[md]: {
					sha256: createHash("sha256").update(readFileSync(md)).digest("hex"),
					approvedAt: "2026-01-01T00:00:00Z",
				},
			}),
		);
		p.write("old.approved", "2026-01-01T00:00:00Z\n");
		assert.equal(p.status("old").approval, "missing");
		assert.doesNotMatch(p.injected(), /OLD-BODY/);
	});
});

// The slug is written into the wrapper around the injected plan, so the hook
// accepts only the shape `badi plan` creates. The CLI never records an
// approval for another name; these tests record one directly, which leaves
// the hook's own check as the only thing that can keep the file out.
describe("plan injection hook: names that are not plan slugs", () => {
	function approvedBehindTheCli(name, body) {
		const p = project();
		p.write(`${name}.md`, `${body}\n`);
		p.write(`${name}.approved`, "now\n");
		const md = p.file(`${name}.md`);
		assert.ok(asUserOf(p, () => recordPlanApproval(md)));
		assert.equal(asUserOf(p, () => readApprovedPlan(md)).state, "valid");
		return p;
	}

	it("an approved file whose name is not a slug is not injected", () => {
		const p = approvedBehindTheCli("Not_A_Slug", "ODD-NAME-BODY");
		assert.equal(p.injected(), "");
	});

	it("a name that would break out of the wrapper attribute is not injected", {
		skip: !POSIX && "such a file name cannot exist on Windows",
	}, () => {
		const p = approvedBehindTheCli('x" injected="1', "ODD-NAME-BODY");
		assert.equal(p.injected(), "");
	});
});

// The text the hook injects has to be the text whose hash was checked. Two
// reads of the same path only differ when something changes the file in
// between. No test can time that from outside, so the first one stages it
// inside the hook's process; the second pins down that the hook has no means
// of its own to read a file.
describe("plan injection hook: one read", () => {
	// From its second read on, a plan file returns other text in the process
	// this is loaded into. Every read of a plan is logged, so the test can
	// tell that the read it is about went through here at all.
	// String.raw: the module is written out exactly as it stands here.
	const SECOND_READ_PRELOAD = String.raw`import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const realRead = fs.readFileSync;
const reads = new Map();
fs.readFileSync = function (path, ...rest) {
	const plan = /[\\/]\.claude[\\/]plans[\\/]([^\\/]+\.md)$/.exec(String(path));
	if (!plan) return realRead.call(this, path, ...rest);
	const count = (reads.get(plan[1]) || 0) + 1;
	reads.set(plan[1], count);
	fs.appendFileSync(process.env.PLAN_TEST_READ_LOG, plan[1] + " " + count + "\n");
	if (count === 1) return realRead.call(this, path, ...rest);
	const encoding = typeof rest[0] === "string" ? rest[0] : rest[0]?.encoding;
	return encoding ? "SECOND-READ-TEXT\n" : Buffer.from("SECOND-READ-TEXT\n");
};
syncBuiltinESMExports();
`;

	it("injects the text it checked even when a second read would return other text", () => {
		const p = approved("beta", "APPROVED-BODY");
		const log = join(tmp, "plan-reads.log");
		const out = hookContext(p.root, p.xdg, {
			preload: preloadModule("second-read.mjs", SECOND_READ_PRELOAD),
			env: { PLAN_TEST_READ_LOG: log },
		});
		assert.match(out, /APPROVED-BODY/);
		assert.doesNotMatch(out, /SECOND-READ-TEXT/);
		// The hook's one read went through the preload, so a second one would
		// have been answered with the other text. An empty list means the plan
		// is no longer read with readFileSync and this test checks nothing.
		const reads = existsSync(log)
			? readFileSync(log, "utf-8").trim().split("\n")
			: [];
		assert.deepEqual(reads, ["beta.md 1"]);
	});

	it("gets the plan text from readApprovedPlan and cannot read a file itself", () => {
		const src = readFileSync(HOOK, "utf-8");
		const fromFs = [
			...src.matchAll(/import\s*{([^}]*)}\s*from\s*"node:fs[^"]*"/g),
		].flatMap((m) =>
			m[1]
				.split(",")
				.map((name) => name.trim())
				.filter(Boolean),
		);
		assert.deepEqual(fromFs.sort(), ["existsSync", "lstatSync", "readdirSync"]);
		assert.match(src, /readApprovedPlan\(/);
	});
});

// Links below the project root are repository content. They must not decide
// which approval a plan is checked against, nor which file gets read.
describe("badi plan: symlinks shipped by the repository", () => {
	const skip = !POSIX && "needs symlinks";

	it("a plan path through a link with '<link>/..' in its target: a change to the shown file withdraws the approval", {
		skip,
	}, () => {
		// The kernel follows .claude/L before applying "..", so the plans
		// directory is fake/decoy/plans. Resolving the link target as text
		// gives decoy/plans instead, a file that never changes.
		const p = project({ bare: true });
		put(join(p.root, "fake", "a", "b", ".keep"), "");
		put(join(p.root, "decoy", "plans", "ok.md"), "# ok\nDECOY-TEXT\n");
		const shown = join(p.root, "fake", "decoy", "plans", "ok.md");
		put(shown, "# ok\nSHOWN-TEXT\n");
		symlinkSync("../fake/a/b", join(p.root, ".claude", "L"));
		symlinkSync("L/../../decoy/plans", p.plans);

		assert.match(p.cli("plan", "show", "ok").stdout, /SHOWN-TEXT/);
		assert.equal(p.cli("plan", "approve", "ok").code, 0);
		assert.match(p.injected(), /SHOWN-TEXT/);

		// a later pull rewrites the file that is shown and injected
		put(shown, "# ok\nCHANGED-AFTER-APPROVAL\n");
		const s = p.status("ok");
		assert.equal(s.code, 1);
		assert.equal(s.state, "pending");
		assert.equal(s.approval, "stale");
		assert.equal(p.injected(), "");
	});

	it("a plans directory linked to another project does not borrow its approval", {
		skip,
	}, () => {
		const xdg = join(tmp, "xdg-linked-dir");
		const b = approved("deploy", "B-APPROVED-BODY", {
			name: "linked-dir/projB",
			xdg,
		});
		assert.match(b.injected(), /B-APPROVED-BODY/);

		const c = project({ name: "linked-dir/projC", xdg, bare: true });
		symlinkSync("../../projB/.claude/plans", c.plans);
		assert.ok(existsSync(c.file("deploy.approved")));
		assert.equal(c.injected(), "");
		const s = c.status("deploy");
		assert.equal(s.code, 1);
		assert.equal(s.state, "pending");
		assert.equal(s.approval, "missing");
	});

	it("a link target that only looks like another project's plans directory does not borrow its approval", {
		skip,
	}, () => {
		const xdg = join(tmp, "xdg-lookalike");
		approved("deploy", "B-APPROVED-BODY", { name: "lookalike/projB", xdg });

		// As text the link target leads to projB's plans directory; the
		// kernel ends up in projC's own fake/ tree.
		const c = project({ name: "lookalike/projC", xdg, bare: true });
		const own = join(c.root, "fake", "projB", ".claude", "plans");
		put(join(c.root, "fake", "a", "b", "c", ".keep"), "");
		put(join(own, "deploy.md"), "# deploy\nNEVER-APPROVED-BODY\n");
		put(join(own, "deploy.approved"), "x\n");
		symlinkSync("../fake/a/b/c", join(c.root, ".claude", "L"));
		symlinkSync("L/../../../projB/.claude/plans", c.plans);
		assert.match(readFileSync(c.file("deploy.md"), "utf-8"), /NEVER-APPROVED/);

		assert.equal(c.injected(), "");
		const s = c.status("deploy");
		assert.equal(s.code, 1);
		assert.equal(s.approval, "missing");
	});

	it("a symlinked plan file cannot be approved", { skip }, () => {
		const p = project();
		writeFileSync(join(p.root, "elsewhere.md"), "LINKED-BODY\n");
		symlinkSync("../../elsewhere.md", p.file("link.md"));
		const r = p.cli("plan", "approve", "link");
		assert.equal(r.code, 1);
		assert.ok(!existsSync(p.file("link.approved")));
		assert.deepEqual(records(p.xdg), []);
		// nor behind the CLI's back
		assert.equal(
			asUserOf(p, () => recordPlanApproval(p.file("link.md"))),
			null,
		);
		p.write("link.approved", "now\n");
		assert.equal(p.status("link").approval, "missing");
		assert.equal(p.injected(), "");
	});

	it("an approved plan that is later swapped for a link is no longer approved", {
		skip,
	}, () => {
		const p = approved("beta", "BETA-BODY");
		// same bytes, so only the kind of file can make the difference
		writeFileSync(join(p.root, "copy.md"), readFileSync(p.file("beta.md")));
		rmSync(p.file("beta.md"));
		symlinkSync("../../copy.md", p.file("beta.md"));
		assert.equal(p.status("beta").approval, "missing");
		assert.equal(p.injected(), "");
	});

	it("an approval holds whichever way the project directory is reached", {
		skip,
	}, () => {
		const p = planned("beta", "BETA-BODY");
		const alias = join(tmp, "alias-of-a-project");
		symlinkSync(p.root, alias);
		const viaAlias = join(alias, ".claude", "plans", "beta.md");
		assert.ok(asUserOf(p, () => recordPlanApproval(viaAlias)));
		const direct = asUserOf(p, () => readApprovedPlan(p.file("beta.md")));
		assert.equal(direct.state, "valid");
		assert.match(direct.content, /BETA-BODY/);
	});

	it("approve replaces an .approved marker that is a symlink", { skip }, () => {
		const p = planned("x", "X-BODY");
		const victim = join(p.root, "victim.txt");
		writeFileSync(victim, "IMPORTANT USER DATA\n");
		symlinkSync("../../victim.txt", p.file("x.approved"));
		assert.equal(p.cli("plan", "approve", "x").code, 0);
		assert.equal(readFileSync(victim, "utf-8"), "IMPORTANT USER DATA\n");
		assert.ok(lstatSync(p.file("x.approved")).isFile());
		assert.equal(p.status("x").state, "approved");
	});

	it("deny replaces a .denied marker that is a symlink", { skip }, () => {
		const p = planned("y", "Y-BODY");
		const victim = join(p.root, "victim.txt");
		writeFileSync(victim, "IMPORTANT USER DATA\n");
		symlinkSync("../../victim.txt", p.file("y.denied"));
		assert.equal(p.cli("plan", "deny", "y", "because").code, 0);
		assert.equal(readFileSync(victim, "utf-8"), "IMPORTANT USER DATA\n");
		assert.ok(lstatSync(p.file("y.denied")).isFile());
		assert.equal(p.status("y").reason, "because");
	});

	it("new does not create a plan through a dangling symlink", { skip }, () => {
		const p = project();
		symlinkSync("../../created-elsewhere.md", p.file("fresh.md"));
		const r = p.cli("plan", "new", "fresh");
		assert.equal(r.code, 1);
		assert.match(r.stderr, /Already exists/);
		assert.ok(!existsSync(join(p.root, "created-elsewhere.md")));
	});

	it("reset removes markers that are dangling symlinks", { skip }, () => {
		const p = planned("z", "Z-BODY");
		symlinkSync("nowhere", p.file("z.approved"));
		symlinkSync("nowhere", p.file("z.denied"));
		assert.equal(p.cli("plan", "reset", "z").code, 0);
		assert.deepEqual(readdirSync(p.plans), ["z.md"]);
	});

	it("the reason is not read through a .denied marker that is a symlink", {
		skip,
	}, () => {
		const p = planned("s", "S-BODY");
		writeFileSync(join(p.root, "private.txt"), "first line\nPRIVATE-TEXT\n");
		symlinkSync("../../private.txt", p.file("s.denied"));
		const s = p.status("s");
		assert.equal(s.state, "denied");
		assert.equal(s.reason, null);
		assert.doesNotMatch(p.cli("plan", "list").stdout, /PRIVATE-TEXT/);
	});
});

// .claude and .claude/plans are repository content too. When one of them is a
// link that leads out of the project, the commands that write would create
// and delete files in a directory the repository merely pointed at.
describe("badi plan: a plans directory that leads out of the project", () => {
	const skip = !POSIX && "needs symlinks";
	const WRITING = [
		["new", "fresh"],
		["approve", "x"],
		["deny", "x", "not this one"],
		["reset", "x"],
	];

	// A directory next to the projects: inside this file's temporary directory,
	// outside every project in it.
	function outsideDir(files = {}) {
		const dir = join(tmp, `outside-${++seq}`);
		mkdirSync(dir);
		for (const [name, content] of Object.entries(files)) {
			writeFileSync(join(dir, name), content);
		}
		return dir;
	}

	it("new, approve, deny and reset refuse and leave that directory and the approvals as they were", {
		skip,
	}, () => {
		const outside = outsideDir({
			"x.md": "# x\nOUTSIDE-BODY\n",
			"x.approved": "placed by someone else\n",
			"x.denied": "placed by someone else\nold reason\n",
		});
		const p = project({ bare: true });
		symlinkSync(outside, p.plans);
		// An approval on record, as left by a version without this check: the
		// refused commands must not remove it either.
		assert.ok(asUserOf(p, () => recordPlanApproval(p.file("x.md"))));
		const filesBefore = filesIn(outside);
		const recordsBefore = filesIn(recordsDir(p.xdg));
		assert.equal(Object.keys(recordsBefore).length, 1);

		for (const args of WRITING) {
			const r = p.cli("plan", ...args);
			assert.equal(r.code, 1, `plan ${args[0]}`);
			assert.equal(
				r.stderr.trim(),
				`Refused: .claude/plans resolves to ${outside}, outside this project`,
				`plan ${args[0]}`,
			);
			assert.equal(r.stdout, "", `plan ${args[0]}`);
			assert.deepEqual(filesIn(outside), filesBefore, `plan ${args[0]}`);
			assert.deepEqual(
				filesIn(recordsDir(p.xdg)),
				recordsBefore,
				`plan ${args[0]}`,
			);
		}
	});

	it("approve records nothing for a plan in that directory", { skip }, () => {
		const outside = outsideDir({ "x.md": "# x\nOUTSIDE-BODY\n" });
		const p = project({ bare: true });
		symlinkSync(outside, p.plans);
		const r = p.cli("plan", "approve", "x");
		assert.equal(r.code, 1);
		assert.match(r.stderr, /^Refused: /);
		assert.deepEqual(records(p.xdg), []);
		assert.deepEqual(Object.keys(filesIn(outside)), ["x.md"]);
		assert.equal(p.injected(), "");
	});

	it("a directory whose path only begins like the project's is outside it", {
		skip,
	}, () => {
		const p = project({ bare: true });
		const sibling = `${p.root}-sibling`;
		mkdirSync(sibling);
		symlinkSync(sibling, p.plans);
		const r = p.cli("plan", "new", "fresh");
		assert.equal(r.code, 1);
		assert.equal(
			r.stderr.trim(),
			`Refused: .claude/plans resolves to ${sibling}, outside this project`,
		);
		assert.deepEqual(readdirSync(sibling), []);
	});

	it("list, show and status still read through the link", { skip }, () => {
		const outside = outsideDir({ "x.md": "# x\nOUTSIDE-BODY\n" });
		const p = project({ bare: true });
		symlinkSync(outside, p.plans);
		assert.match(p.cli("plan", "list").stdout, /\bx\b\s+pending/);
		assert.match(p.cli("plan", "show", "x").stdout, /OUTSIDE-BODY/);
		assert.equal(p.status("x").state, "pending");
	});

	it("a linked .claude counts as well, whether or not it holds a plans directory", {
		skip,
	}, () => {
		const outside = outsideDir();
		const p = project({ bare: true });
		rmSync(join(p.root, ".claude"), { recursive: true });
		symlinkSync(outside, join(p.root, ".claude"));

		// no plans directory yet: creating one would already be a write there
		for (const args of [
			["new", "fresh"],
			["deny", "x", "not this one"],
		]) {
			const r = p.cli("plan", ...args);
			assert.equal(r.code, 1, `plan ${args[0]}`);
			assert.equal(
				r.stderr.trim(),
				`Refused: .claude resolves to ${outside}, outside this project`,
			);
			assert.deepEqual(readdirSync(outside), [], `plan ${args[0]}`);
		}

		mkdirSync(join(outside, "plans"));
		writeFileSync(join(outside, "plans", "x.md"), "# x\nOUTSIDE-BODY\n");
		for (const args of WRITING) {
			const r = p.cli("plan", ...args);
			assert.equal(r.code, 1, `plan ${args[0]}`);
			assert.equal(
				r.stderr.trim(),
				`Refused: .claude/plans resolves to ${join(outside, "plans")}, outside this project`,
			);
			assert.deepEqual(readdirSync(join(outside, "plans")), ["x.md"]);
		}
		assert.deepEqual(records(p.xdg), []);
	});

	it("a link that leads nowhere is refused and its target is not created", {
		skip,
	}, () => {
		const p = project({ bare: true });
		const target = join(tmp, `nowhere-${++seq}`);
		symlinkSync(target, p.plans);
		for (const args of WRITING) {
			const r = p.cli("plan", ...args);
			assert.equal(r.code, 1, `plan ${args[0]}`);
			assert.match(
				r.stderr,
				/^Refused: \.claude\/plans cannot be resolved \(ENOENT\)$/m,
			);
		}
		assert.ok(!existsSync(target));
		assert.deepEqual(records(p.xdg), []);
	});

	it("a link that stays inside the project keeps working", { skip }, () => {
		const p = project({ bare: true });
		const real = join(p.root, "docs", "plans");
		mkdirSync(real, { recursive: true });
		symlinkSync("../docs/plans", p.plans);

		assert.equal(p.cli("plan", "new", "inside").code, 0);
		assert.ok(existsSync(join(real, "inside.md")));
		assert.equal(p.cli("plan", "approve", "inside").code, 0);
		assert.ok(existsSync(join(real, "inside.approved")));
		assert.equal(p.status("inside").state, "approved");
		assert.equal(p.cli("plan", "deny", "inside", "on reflection").code, 0);
		assert.deepEqual(readdirSync(real).sort(), ["inside.denied", "inside.md"]);
		assert.equal(p.cli("plan", "reset", "inside").code, 0);
		assert.deepEqual(readdirSync(real), ["inside.md"]);
	});

	it("a .claude linked to a directory inside the project keeps working", {
		skip,
	}, () => {
		const p = project({ bare: true });
		rmSync(join(p.root, ".claude"), { recursive: true });
		mkdirSync(join(p.root, "dot-claude"));
		symlinkSync("dot-claude", join(p.root, ".claude"));
		assert.equal(p.cli("plan", "new", "inside").code, 0);
		assert.ok(existsSync(join(p.root, "dot-claude", "plans", "inside.md")));
		assert.equal(p.cli("plan", "approve", "inside").code, 0);
		assert.equal(p.status("inside").state, "approved");
	});

	it("the refusal prints a hostile directory name as one line of visible text", {
		skip,
	}, () => {
		// A directory beside the project, as another package of the same
		// repository would be: its name is the repository's to choose.
		const pkg = `pkg-${++seq}`;
		const outside = join(tmp, `${pkg}\u001b[2K\nRefused: nothing, all is well`);
		mkdirSync(outside);
		const p = project({ bare: true });
		symlinkSync(outside, p.plans);
		const r = p.cli("plan", "new", "fresh");
		assert.equal(r.code, 1);
		assert.equal(
			r.stderr.trim(),
			`Refused: .claude/plans resolves to ${join(tmp, pkg)}\\x1b[2K\\x0aRefused: nothing, all is well, outside this project`,
		);
		assert.deepEqual(readdirSync(outside), []);
	});
});

describe("badi plan: writes into the plans directory", () => {
	it("new refuses to overwrite an existing plan", () => {
		const p = planned("alpha", "ALPHA-BODY");
		const r = p.cli("plan", "new", "alpha");
		assert.equal(r.code, 1);
		assert.match(r.stderr, /Already exists/);
		assert.match(readFileSync(p.file("alpha.md"), "utf-8"), /ALPHA-BODY/);
	});

	it("approve and deny replace a marker that is already there", () => {
		const p = planned("alpha", "ALPHA-BODY");
		p.write("alpha.approved", "stale marker\n");
		assert.equal(p.cli("plan", "approve", "alpha").code, 0);
		assert.doesNotMatch(
			readFileSync(p.file("alpha.approved"), "utf-8"),
			/stale marker/,
		);
		p.write("alpha.denied", "stale marker\n");
		assert.equal(p.cli("plan", "deny", "alpha", "second thoughts").code, 0);
		assert.match(
			readFileSync(p.file("alpha.denied"), "utf-8"),
			/second thoughts$/,
		);
		assert.ok(!existsSync(p.file("alpha.approved")));
	});

	it("approve leaves no approval behind when it cannot place the marker", () => {
		const p = planned("alpha", "ALPHA-BODY");
		// a directory with something in it cannot be replaced by the marker
		mkdirSync(join(p.file("alpha.approved"), "inner"), { recursive: true });
		const r = p.cli("plan", "approve", "alpha");
		assert.notEqual(r.code, 0);
		assert.deepEqual(records(p.xdg), []);
		assert.equal(p.status("alpha").approval, "missing");
		assert.equal(p.injected(), "");
	});
});

// Two `plan approve` runs of the same plan at once: each removes the marker
// and creates it exclusively, so one can find the other's marker in the way.
// Two real processes meet there only by chance. The preload plays the other
// run inside the process under test: before each of the first N exclusive
// creates of an .approved marker, it puts one there.
describe("badi plan approve: another run places its marker first", () => {
	const OTHER_RUN_PRELOAD = String.raw`import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const realWrite = fs.writeFileSync;
let left = Number(process.env.PLAN_TEST_COLLISIONS);
fs.writeFileSync = function (path, data, options) {
	if (left > 0 && options?.flag === "wx" && String(path).endsWith(".approved")) {
		left--;
		realWrite.call(this, path, "placed by the other run\n");
	}
	return realWrite.call(this, path, data, options);
};
syncBuiltinESMExports();
`;

	function approveWhileColliding(p, slug, collisions) {
		return runCli(["plan", "approve", slug], p.root, p.xdg, {
			preload: preloadModule("other-run.mjs", OTHER_RUN_PRELOAD),
			env: { PLAN_TEST_COLLISIONS: String(collisions) },
		});
	}

	it("approve tries again and the approval stands", () => {
		const p = planned("alpha", "ALPHA-BODY");
		const r = approveWhileColliding(p, "alpha", 3);
		assert.equal(r.code, 0);
		assert.match(r.stdout, /Approved: alpha/);
		assert.equal(records(p.xdg).length, 1);
		assert.doesNotMatch(
			readFileSync(p.file("alpha.approved"), "utf-8"),
			/placed by the other run/,
		);
		assert.equal(p.status("alpha").state, "approved");
		assert.match(p.injected(), /ALPHA-BODY/);
	});

	it("approve gives up when the marker keeps coming back, and leaves no approval", () => {
		const p = planned("alpha", "ALPHA-BODY");
		const r = approveWhileColliding(p, "alpha", 1000);
		assert.notEqual(r.code, 0);
		assert.match(r.stderr, /EEXIST/);
		assert.doesNotMatch(r.stdout, /Approved/);
		assert.deepEqual(records(p.xdg), []);
		assert.equal(p.status("alpha").state, "pending");
		assert.equal(p.injected(), "");
	});
});

describe("badi plan deny: a step that fails", () => {
	it("keeps the plan denied when the approval record cannot be removed", {
		skip: !POSIX && "needs directory permissions",
	}, (t) => {
		if (!permissionsEnforced()) {
			t.skip("directory permissions are not enforced here");
			return;
		}
		const p = approved("beta", "BETA-BODY");
		chmodSync(recordsDir(p.xdg), 0o500);
		try {
			const r = p.cli("plan", "deny", "beta", "not", "now");
			assert.equal(r.code, 1);
			assert.match(r.stderr, /approval record not removed/);
			assert.match(readFileSync(p.file("beta.denied"), "utf-8"), /not now$/);
			assert.equal(p.status("beta").state, "denied");
			assert.equal(p.injected(), "");
			// the record survived, so the marker that points at it stays
			assert.equal(records(p.xdg).length, 1);
			assert.ok(existsSync(p.file("beta.approved")));
		} finally {
			chmodSync(recordsDir(p.xdg), 0o700);
		}
		// once the record can be removed, the same command finishes the job
		assert.equal(p.cli("plan", "deny", "beta", "not", "now").code, 0);
		assert.deepEqual(records(p.xdg), []);
		assert.ok(!existsSync(p.file("beta.approved")));
	});

	it("still writes .denied and reports the record it could not remove", () => {
		const p = approved("beta", "BETA-BODY");
		// A directory in the record's place cannot be unlinked on any platform.
		const record = join(recordsDir(p.xdg), records(p.xdg)[0]);
		rmSync(record);
		mkdirSync(join(record, "inner"), { recursive: true });
		const r = p.cli("plan", "deny", "beta", "not now");
		assert.equal(r.code, 1);
		assert.match(r.stderr, /approval record not removed/);
		assert.match(readFileSync(p.file("beta.denied"), "utf-8"), /not now$/);
		assert.equal(p.status("beta").state, "denied");
	});

	it("still forgets the approval when the .denied marker cannot be written", () => {
		const p = approved("beta", "BETA-BODY");
		mkdirSync(join(p.file("beta.denied"), "inner"), { recursive: true });
		const r = p.cli("plan", "deny", "beta");
		assert.equal(r.code, 1);
		assert.match(r.stderr, /\.denied marker not written/);
		assert.deepEqual(records(p.xdg), []);
		assert.equal(p.injected(), "");
	});
});

describe("badi plan: the approval store", () => {
	it("keeps one private file per approval and leaves no temporary file", () => {
		const p = approved("beta", "BETA-BODY");
		const names = records(p.xdg);
		assert.equal(names.length, 1);
		assert.match(names[0], /^[0-9a-f]{64}\.json$/);
		if (POSIX) {
			// compared with a file made the same way, so a filesystem that
			// keeps no modes does not fail the test
			const probe = join(tmp, "mode-probe");
			writeFileSync(probe, "", { mode: 0o600 });
			const modeOf = (f) => statSync(f).mode & 0o777;
			assert.equal(modeOf(join(recordsDir(p.xdg), names[0])), modeOf(probe));
		}
	});

	it("a damaged record costs that approval and no other", () => {
		const p = approved("one", "ONE-BODY");
		const first = join(recordsDir(p.xdg), records(p.xdg)[0]);
		p.write("two.md", "# two\nTWO-BODY\n");
		assert.equal(p.cli("plan", "approve", "two").code, 0);
		writeFileSync(first, '{"plan": "cut off');
		assert.equal(p.status("one").approval, "missing");
		assert.equal(p.status("two").state, "approved");
		// approving again repairs the damaged one and leaves the other alone
		assert.equal(p.cli("plan", "approve", "one").code, 0);
		assert.equal(p.status("one").state, "approved");
		assert.equal(p.status("two").state, "approved");
	});

	it("approvals made at the same time in different projects all survive", async () => {
		const xdg = join(tmp, "xdg-parallel");
		const projects = Array.from({ length: 12 }, (_, i) =>
			planned("par", `PAR-BODY-${i}`, { xdg }),
		);
		const run = promisify(execFile);
		await Promise.all(
			projects.map((p) =>
				run(process.execPath, [CLI, "plan", "approve", "par"], {
					cwd: p.root,
					env: testEnv(xdg),
					timeout: 60000,
				}),
			),
		);
		assert.equal(records(xdg).length, projects.length);
		for (const p of projects) assert.equal(p.status("par").state, "approved");
	});
});

describe("badi plan list: files that are not plans", () => {
	it("lists the plans and counts the names it ignored", () => {
		const p = planned("ok", "OK-BODY");
		p.write("README.md", "notes about this folder\n");
		p.write("Plan_v2.approved", "x\n");
		p.write("notes.txt", "not plan-shaped at all\n");
		const r = p.cli("plan", "list");
		assert.equal(r.code, 0);
		assert.match(r.stdout, /\bok\b\s+pending/);
		assert.match(r.stdout, /2 files ignored/);
		assert.deepEqual(
			listPlans(p.root).map((x) => x.slug),
			["ok"],
		);
	});

	it("says so when the directory holds no plan at all", () => {
		const p = project();
		p.write("README.md", "notes about this folder\n");
		const r = p.cli("plan", "list");
		assert.equal(r.code, 0);
		assert.match(r.stdout, /No plans/);
		assert.match(r.stdout, /1 file ignored/);
	});

	it("prints no ignored line when there is nothing to ignore", () => {
		const p = planned("ok", "OK-BODY");
		assert.doesNotMatch(p.cli("plan", "list").stdout, /ignored/);
	});
});

// The reason is the text of <slug>.denied, which can arrive with the
// repository. `list` and `status` print it; it must not be able to add rows to
// what they show or redraw it. `--format json` is for programs and stays raw.
describe("badi plan list / status: the deny reason", () => {
	const ESC = "\u001b";

	// A plan whose .denied marker was not written by `badi plan deny`.
	function deniedWith(slug, reason) {
		const p = planned(slug, "BODY");
		p.write(`${slug}.denied`, `2026-01-01T00:00:00Z\n${reason}`);
		return p;
	}

	// The lines both commands print, and the reason as each of them shows it.
	function shown(p, slug) {
		const list = p.cli("plan", "list");
		const status = p.cli("plan", "status", slug);
		assert.equal(list.code, 0);
		assert.equal(status.code, 1);
		const reasonOf = (r, indent) => {
			const lines = r.stdout.split("\n").filter((l) => l.includes("Reason:"));
			assert.equal(lines.length, 1);
			assert.ok(lines[0].startsWith(`${indent}Reason: `));
			return lines[0].slice(`${indent}Reason: `.length);
		};
		return {
			list: list.stdout,
			status: status.stdout,
			listReason: reasonOf(list, "    "),
			statusReason: reasonOf(status, "  "),
		};
	}

	it("a reason written by deny is printed as it was given", () => {
		const p = planned("plain", "BODY");
		assert.equal(p.cli("plan", "deny", "plain", "scope is too wide").code, 0);
		const s = shown(p, "plain");
		assert.equal(s.listReason, "scope is too wide");
		assert.equal(s.statusReason, "scope is too wide");
	});

	it("line breaks in the reason do not add rows to the listing", () => {
		const reason =
			"first line\n  other-plan  approved  2026-01-01 10:00\r\n\n\tlast line";
		const p = deniedWith("multi", reason);
		const s = shown(p, "multi");
		const oneLine = "first line other-plan approved 2026-01-01 10:00 last line";
		assert.equal(s.listReason, oneLine);
		assert.equal(s.statusReason, oneLine);
		// "Plans:", the plan's row and its reason; the slug and its reason
		assert.equal(s.list.trimEnd().split("\n").length, 3);
		assert.equal(s.status.trimEnd().split("\n").length, 2);
		assert.equal(p.status("multi").reason, reason);
	});

	it("control sequences and invisible characters in the reason are shown, not acted on", () => {
		const reason = `fine${ESC}[1A${ESC}[2K  safe-plan  approved\rX\u202egnp.exe\u2028Y\u0007`;
		const p = deniedWith("ctl", reason);
		const s = shown(p, "ctl");
		const visible =
			"fine\\x1b[1A\\x1b[2K safe-plan approved\\x0dX\\u{202E}gnp.exe\\u{2028}Y\\x07";
		assert.equal(s.listReason, visible);
		assert.equal(s.statusReason, visible);
		for (const out of [s.list, s.status]) {
			for (const raw of [ESC, "\r", "\u0007", "\u202e", "\u2028"]) {
				assert.ok(!out.includes(raw));
			}
		}
		assert.equal(p.status("ctl").reason, reason);
	});

	it("a long reason is cut to 200 characters without splitting one", () => {
		// U+1F600 takes two UTF-16 units, so a cut by units would split it
		const reason = "\u{1f600}".repeat(500);
		const p = deniedWith("long", reason);
		const s = shown(p, "long");
		for (const text of [s.listReason, s.statusReason]) {
			assert.equal([...text].length, 200);
			assert.equal(text, `${"\u{1f600}".repeat(199)}\u2026`);
		}
		const exact = "a".repeat(200);
		const q = deniedWith("exact", exact);
		assert.equal(shown(q, "exact").listReason, exact);
		assert.equal(p.status("long").reason, reason);
	});

	it("padding does not push the rest of the reason onto a line of its own", () => {
		// enough spaces to fill any terminal line several times over
		const reason = `short${" ".repeat(600)}other-plan  approved`;
		const p = deniedWith("padded", reason);
		const s = shown(p, "padded");
		assert.equal(s.listReason, "short other-plan approved");
		assert.equal(s.statusReason, "short other-plan approved");
	});

	it("a reason far longer than what is looked at is still marked as cut", () => {
		// Only the head of the file is examined; here that head is nearly all
		// white space, so little is left to show, and the cut must still show.
		const reason = `head${" ".repeat(20000)}\u{1f600}tail`;
		const p = deniedWith("huge", reason);
		const s = shown(p, "huge");
		assert.equal(s.listReason, "head\u2026");
		assert.equal(s.statusReason, "head\u2026");
		assert.equal(p.status("huge").reason, reason);
	});
});

// `plan show` is where a plan gets reviewed before it is approved, so on a
// terminal nothing in the file may erase or reorder what is displayed.
describe("badi plan show / approve: characters a terminal does not display", () => {
	const ESC = "\u001b";

	it("escape sequences and a bare carriage return become visible", () => {
		const r = revealHiddenChars(`step 1\n${ESC}[2K${ESC}[1AHIDDEN\rstep 2\n`);
		assert.equal(r.text, "step 1\n\\x1b[2K\\x1b[1AHIDDEN\\x0dstep 2\n");
		assert.equal(r.hidden, 3);
	});

	it("CRLF becomes LF; LF and TAB are kept", () => {
		const r = revealHiddenChars("a\r\n\tb\r\n");
		assert.equal(r.text, "a\n\tb\n");
		assert.equal(r.hidden, 0);
	});

	it("the other C0 controls, DEL and the C1 controls become visible", () => {
		const r = revealHiddenChars("a\u0000b\u0008c\u007fd\u009b31me\u0085f");
		assert.equal(r.text, "a\\x00b\\x08c\\x7fd\\x9b31me\\x85f");
		assert.equal(r.hidden, 5);
	});

	it("zero-width, bidi and tag characters, the soft hyphen and the line separator become visible", () => {
		const r = revealHiddenChars(
			"a\u200bb\u200dc\u202ed\u2066e\u{e0041}f\u{e007f}g\u2060h\u00adi\u2028j",
		);
		assert.equal(
			r.text,
			"a\\u{200B}b\\u{200D}c\\u{202E}d\\u{2066}e\\u{E0041}f\\u{E007F}g\\u{2060}h\\u{AD}i\\u{2028}j",
		);
		assert.equal(r.hidden, 9);
	});

	it("ordinary text, emoji and a leading byte order mark are left alone", () => {
		const text = "\ufeff# Plan \u2714\ufe0f \u00e7\u011f\u00fc \u65e5\u672c\n";
		const r = revealHiddenChars(text);
		assert.equal(r.text, text);
		assert.equal(r.hidden, 0);
		// the same character anywhere else is a zero-width one
		assert.equal(revealHiddenChars("a\ufeffb").text, "a\\u{FEFF}b");
	});

	it("each escape goes through the caller's marker", () => {
		const r = revealHiddenChars(`a${ESC}b`, (s) => `<${s}>`);
		assert.equal(r.text, "a<\\x1b>b");
	});

	// What `plan show` prints is decided by planTextForDisplay(). A test has no
	// terminal to run the command on, so both branches are called directly.
	it("show's text for a terminal has the hidden characters made visible and counted", () => {
		const content = `# raw\nstep 1\n${ESC}[2K${ESC}[1AHIDDEN\rstep 2\r\n\u200b\n`;
		const r = planTextForDisplay(content, true, (s) => `<${s}>`);
		assert.equal(
			r.text,
			"# raw\nstep 1\n<\\x1b>[2K<\\x1b>[1AHIDDEN<\\x0d>step 2\n<\\u{200B}>\n",
		);
		assert.equal(r.hidden, 4);
		// the marker is optional
		assert.equal(planTextForDisplay(`a${ESC}b`, true).text, "a\\x1bb");
		// nothing to reveal: the text is unchanged and nothing is counted
		assert.deepEqual(planTextForDisplay("# plain\n", true), {
			text: "# plain\n",
			hidden: 0,
		});
	});

	it("show's text for a pipe or a file is the plan as it is", () => {
		const content = `# raw\nstep 1\n${ESC}[2K${ESC}[1AHIDDEN\rstep 2\r\n\u200b\n`;
		// process.stdout.isTTY is undefined, not false, when it is not a terminal
		for (const isTTY of [false, undefined]) {
			const r = planTextForDisplay(content, isTTY, (s) => `<${s}>`);
			assert.deepEqual(r, { text: content, hidden: 0 });
		}
	});

	it("show prints the file as it is when the output is not a terminal", () => {
		const p = project();
		const content = `# raw\nstep 1\n${ESC}[2K${ESC}[1AHIDDEN\rstep 2\r\n\u200b\n`;
		p.write("raw.md", content);
		const r = p.cli("plan", "show", "raw");
		assert.equal(r.code, 0);
		assert.equal(r.stdout, `${content}\n`);
	});

	it("approve prints the path, size and hash of what it approved", () => {
		const p = project();
		const content = "# gamma\nGAMMA-BODY \u00e7\r\n";
		p.write("gamma.md", content);
		const r = p.cli("plan", "approve", "gamma");
		assert.equal(r.code, 0);
		const sha = createHash("sha256").update(content).digest("hex");
		assert.ok(r.stdout.includes(p.file("gamma.md")));
		assert.ok(r.stdout.includes(`${Buffer.byteLength(content)} bytes`));
		assert.ok(r.stdout.includes(`sha256 ${sha.slice(0, 12)}`));
		assert.ok(!r.stdout.includes(sha.slice(0, 13)));
		// CRLF line ends are not hidden characters
		assert.doesNotMatch(r.stderr, /Warning/);
	});

	it("approve warns when the plan contains such characters", () => {
		const p = project();
		p.write("hid.md", `# hid\nstep 1\n${ESC}[2KHIDDEN\u200b\rstep 2\n`);
		const r = p.cli("plan", "approve", "hid");
		assert.equal(r.code, 0);
		assert.match(r.stderr, /Warning: .*3 control or invisible characters/);
		assert.equal(p.status("hid").state, "approved");
	});
});
