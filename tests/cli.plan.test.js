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
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
	readApprovedPlan,
	recordPlanApproval,
} from "../.claude/hooks/_util.mjs";
import { listPlans, revealHiddenChars } from "../lib/commands/plan.js";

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
	// inside a git hook (which exports GIT_DIR) may change the result.
	for (const key of Object.keys(env)) {
		if (
			key.startsWith("BADI_PLAN_INJECT_") ||
			key.startsWith("GIT_") ||
			key === "BADI_HOOK_DEBUG"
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
		// The hook asks git for the project root. Projects sit below `tmp`;
		// this keeps git from adopting a repository that happens to be above.
		GIT_CEILING_DIRECTORIES: tmp,
	};
}

function runCli(args, cwd, xdg) {
	const r = spawnSync(process.execPath, [CLI, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 30000,
		env: testEnv(xdg),
	});
	return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

// What the UserPromptSubmit hook adds to the agent's context ("" if nothing).
function hookContext(cwd, xdg) {
	const r = spawnSync(process.execPath, [HOOK], {
		cwd,
		input: JSON.stringify({ prompt: "hello" }),
		encoding: "utf-8",
		timeout: 30000,
		env: testEnv(xdg),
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
// between, which a test cannot stage reliably; what can be pinned down is that
// the hook has no means of its own to read a file.
describe("plan injection hook: one read", () => {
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

	it("zero-width, bidi and tag characters become visible", () => {
		const r = revealHiddenChars(
			"a\u200bb\u200dc\u202ed\u2066e\u{e0041}f\u{e007f}g\u2060h",
		);
		assert.equal(
			r.text,
			"a\\u{200B}b\\u{200D}c\\u{202E}d\\u{2066}e\\u{E0041}f\\u{E007F}g\\u{2060}h",
		);
		assert.equal(r.hidden, 7);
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
