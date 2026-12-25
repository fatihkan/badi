import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
	planApprovalState,
	recordPlanApproval,
	removePlanApproval,
} from "../../.claude/hooks/_util.mjs";
import { chalk } from "../cli.js";

// Local plan approval workflow. Plan files live under .claude/plans/.
//
// What makes a plan approved is a record in the user's config directory
// (<config>/badi/plan-approvals/), written by `approve` and bound to this
// project and to the plan's content. The .approved/.denied marker files next
// to the plan show the state inside the project, but a marker is a file in
// the repository and can arrive with a clone: an .approved marker without
// that record, or a plan edited after it was approved, reads as pending.
// A .denied marker is always honoured, since it can only withhold approval.

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLAN_SUFFIXES = [".md", ".approved", ".denied"];

function isValidSlug(slug) {
	return typeof slug === "string" && SLUG_RE.test(slug);
}

function plansDir(cwd) {
	return join(cwd || process.cwd(), ".claude", "plans");
}

function ensureDir(dir) {
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

// lstat, so a link counts as an entry whatever it points at.
function entryStat(path) {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

// Remove whatever sits at `path`. unlink takes a link away, never its target.
function removeEntry(path) {
	try {
		unlinkSync(path);
		return true;
	} catch (e) {
		if (e?.code === "ENOENT") return false;
		throw e;
	}
}

// Markers are written into a directory the repository controls. If it ships
// the marker as a symlink, a plain write follows the link and creates or
// overwrites a file somewhere else with the user's permissions. Whatever is
// there is removed first and the file is created exclusively, so the write
// can only ever produce a new file inside the plans directory.
function replaceMarker(path, content) {
	removeEntry(path);
	writeFileSync(path, content, { flag: "wx" });
}

// Plan-shaped names in the plans directory: the slugs `badi plan` can work
// with, and how many names it cannot.
function scanPlans(cwd) {
	const dir = plansDir(cwd);
	const slugs = new Set();
	let ignored = 0;
	if (!existsSync(dir)) return { slugs, ignored };
	for (const f of readdirSync(dir)) {
		const suffix = PLAN_SUFFIXES.find((s) => f.endsWith(s));
		if (!suffix) continue;
		const slug = f.slice(0, -suffix.length);
		// A README.md or a hand-named file is not a plan, and must not take
		// the listing of every real plan down with it.
		if (isValidSlug(slug)) slugs.add(slug);
		else ignored++;
	}
	return { slugs, ignored };
}

function plansOf(slugs, cwd) {
	return [...slugs]
		.map((slug) => planStatus(slug, cwd))
		.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
}

export function listPlans(cwd) {
	return plansOf(scanPlans(cwd).slugs, cwd);
}

export function planStatus(slug, cwd) {
	if (!isValidSlug(slug)) throw new Error(`Invalid plan slug: ${slug}`);
	const dir = plansDir(cwd);
	const md = join(dir, `${slug}.md`);
	const ap = join(dir, `${slug}.approved`);
	const dn = join(dir, `${slug}.denied`);
	let state = "pending";
	let reason = null;
	let mtimeMs = 0;
	// null: no .approved marker is in play. Otherwise the local approval
	// behind the marker:
	// "valid" | "stale" (plan changed since) | "missing" (not approved here).
	let approval = null;
	const denied = entryStat(dn);
	const approved = entryStat(ap);
	// A denial outranks the approved marker: `deny` writes .denied first, so
	// the plan stays denied even when the rest of the command failed.
	if (denied) {
		state = "denied";
		mtimeMs = denied.mtimeMs;
		// Only a regular file is read: the reason is printed, and a link here
		// would print whatever file the repository pointed it at.
		if (denied.isFile()) {
			try {
				const lines = readFileSync(dn, "utf-8").split("\n");
				// line 1 is the timestamp, the rest is the reason (null if empty).
				reason = lines.slice(1).join("\n").trim() || null;
			} catch {}
		}
	} else if (approved) {
		approval = planApprovalState(md).state;
		if (approval === "valid") state = "approved";
		mtimeMs = approved.mtimeMs;
	}
	if (existsSync(md)) {
		try {
			const st = statSync(md);
			if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
		} catch {}
	}
	return {
		slug,
		state,
		approval,
		reason,
		mtimeMs,
		hasPlan: existsSync(md),
		planPath: md,
	};
}

// Code points a terminal draws as nothing, or that change the order in which
// it draws the text around them. With them a plan can read differently on
// screen from what gets approved and injected. Variation selectors
// U+FE00-FE0F are left alone: ordinary emoji carry them.
const INVISIBLE_RANGES = [
	[0x00ad, 0x00ad], // soft hyphen
	[0x034f, 0x034f], // combining grapheme joiner
	[0x061c, 0x061c], // arabic letter mark
	[0x180e, 0x180e], // mongolian vowel separator
	[0x200b, 0x200f], // zero-width space and joiners, direction marks
	[0x2028, 0x202e], // line / paragraph separators, bidi embeddings and overrides
	[0x2060, 0x206f], // word joiner, invisible operators, bidi isolates
	[0xfeff, 0xfeff], // zero-width no-break space (byte order mark)
	[0xfff9, 0xfffb], // interlinear annotation marks
	[0xe0000, 0xe007f], // tag characters: an invisible copy of ASCII
	[0xe0100, 0xe01ef], // variation selectors supplement
];

function isInvisible(cp) {
	return INVISIBLE_RANGES.some(([from, to]) => cp >= from && cp <= to);
}

// C0 and C1 control characters and DEL. A terminal acts on these (move the
// cursor, erase a line, return the carriage) rather than drawing them.
function isControl(cp) {
	return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
}

/**
 * Text of a plan as it is safe to review on a terminal. CRLF becomes LF;
 * every other control character except LF and TAB is written as \xNN and
 * every invisible character as \u{NNNN}, so nothing in the file can hide or
 * rearrange what the user is about to approve.
 *
 * @param {string} text
 * @param {(escape: string) => string} [mark] styles each escape, so it can
 *   be told apart from the same characters typed into the plan
 * @returns {{ text: string, hidden: number }} `hidden` counts the replacements
 */
export function revealHiddenChars(text, mark = (s) => s) {
	let out = "";
	let hidden = 0;
	let first = true;
	for (const ch of String(text).replace(/\r\n/g, "\n")) {
		const cp = ch.codePointAt(0);
		// A byte order mark opening the file hides nothing.
		const leadingBom = first && cp === 0xfeff;
		first = false;
		if (ch === "\n" || ch === "\t" || leadingBom) {
			out += ch;
		} else if (isControl(cp)) {
			hidden++;
			out += mark(`\\x${cp.toString(16).padStart(2, "0")}`);
		} else if (isInvisible(cp)) {
			hidden++;
			out += mark(`\\u{${cp.toString(16).toUpperCase()}}`);
		} else {
			out += ch;
		}
	}
	return { text: out, hidden };
}

function printHelp() {
	console.log(chalk.bold("Plan Approval Workflow:"));
	console.log("");
	console.log(
		`  badi plan list                ${chalk.dim("All plans + state")}`,
	);
	console.log(
		`  badi plan new <slug>          ${chalk.dim("Create a plan skeleton markdown")}`,
	);
	console.log(
		`  badi plan show <slug>         ${chalk.dim("Plan contents (hidden characters made visible on a terminal)")}`,
	);
	console.log(
		`  badi plan status <slug>       ${chalk.dim("Approval state (--format json for hook)")}`,
	);
	console.log(
		`  badi plan approve <slug>      ${chalk.dim("Approve the plan as it is now (recorded on this machine)")}`,
	);
	console.log(
		`  badi plan deny <slug> [reason] ${chalk.dim("Deny and forget the approval (.denied marker)")}`,
	);
	console.log(
		`  badi plan reset <slug>        ${chalk.dim("Forget the approval, remove approve/deny markers")}`,
	);
	console.log("");
	console.log(
		chalk.dim(
			"  Approval is recorded in your config directory (badi/plan-approvals/ under",
		),
	);
	console.log(
		chalk.dim(
			"  XDG_CONFIG_HOME or ~/.config), per project and per plan content. A plan",
		),
	);
	console.log(
		chalk.dim(
			"  edited after approval, or one that only carries a marker, reads as pending.",
		),
	);
	console.log(
		chalk.dim(
			"  Marker files: .claude/plans/<slug>.{approved,denied} (state shown in the project)",
		),
	);
}

function cmdList(cwd) {
	const { slugs, ignored } = scanPlans(cwd);
	const plans = plansOf(slugs, cwd);
	if (plans.length === 0) {
		console.log(chalk.dim("No plans. Start with `badi plan new <slug>`."));
		printIgnored(ignored);
		return;
	}
	console.log(chalk.bold("Plans:"));
	const maxLabel = Math.max(...plans.map((p) => p.slug.length));
	for (const p of plans) {
		const stateColor =
			p.state === "approved"
				? chalk.green("approved")
				: p.state === "denied"
					? chalk.red("denied  ")
					: chalk.yellow("pending ");
		const date = p.mtimeMs
			? new Date(p.mtimeMs).toISOString().slice(0, 16).replace("T", " ")
			: "-";
		const planMark = p.hasPlan
			? approvalNote(p)
				? chalk.dim(` (${approvalNote(p)})`)
				: ""
			: chalk.dim(" (no .md)");
		console.log(
			`  ${p.slug.padEnd(maxLabel)}  ${stateColor}  ${chalk.dim(date)}${planMark}`,
		);
		if (p.reason) console.log(chalk.dim(`    Reason: ${p.reason}`));
	}
	printIgnored(ignored);
}

// Says that something was left out, so a plan that is missing from the list
// because of its name does not look like a plan that is not there.
function printIgnored(count) {
	if (count === 0) return;
	console.log(
		chalk.dim(
			`  ${count} ${count === 1 ? "file" : "files"} ignored: the name is not a plan slug (lowercase letters, digits, hyphens)`,
		),
	);
}

// Why a plan with an .approved marker still reads as pending.
function approvalNote(p) {
	if (p.approval === "stale") return "changed since it was approved";
	if (p.approval === "missing")
		return "marker present, not approved on this machine";
	return null;
}

function cmdNew(slug, cwd) {
	if (!isValidSlug(slug)) {
		console.error(chalk.red(`Invalid slug: ${slug} (kebab-case, [a-z0-9-])`));
		process.exit(1);
	}
	const dir = plansDir(cwd);
	ensureDir(dir);
	const path = join(dir, `${slug}.md`);
	const template = `# Plan: ${slug}

> Created: ${new Date().toISOString()}
> State: pending — approve with \`badi plan approve ${slug}\`, reject with \`badi plan deny ${slug}\`.

## Goal
<!-- What will be done? -->

## Steps
1. ...
2. ...

## Test plan
- [ ] ...

## Risks
- ...
`;
	try {
		// Exclusive create: an entry that is already there is never written
		// through, not even a dangling link, which an existence test misses.
		writeFileSync(path, template, { flag: "wx" });
	} catch (e) {
		if (e?.code !== "EEXIST") throw e;
		console.error(chalk.yellow(`Already exists: ${path}`));
		process.exit(1);
	}
	console.log(chalk.green(`Plan created: ${path}`));
}

function cmdShow(slug, cwd) {
	if (!isValidSlug(slug)) {
		console.error(chalk.red(`Invalid slug: ${slug}`));
		process.exit(1);
	}
	const p = planStatus(slug, cwd);
	if (!p.hasPlan) {
		console.error(chalk.red(`Plan file not found: ${p.planPath}`));
		process.exit(1);
	}
	const text = readFileSync(p.planPath, "utf-8");
	// Piped or redirected output is the file as it is. On a terminal the text
	// is what the user reviews before approving, so it must not be able to
	// erase or reorder itself.
	if (!process.stdout.isTTY) {
		console.log(text);
		return;
	}
	const shown = revealHiddenChars(text, chalk.inverse);
	console.log(shown.text);
	if (shown.hidden > 0) {
		console.error(
			chalk.yellow(
				`${hiddenChars(shown.hidden)} in this plan, shown above as \\xNN or \\u{NNNN}`,
			),
		);
	}
}

function hiddenChars(count) {
	return `${count} control or invisible ${count === 1 ? "character" : "characters"}`;
}

function cmdStatus(slug, cwd, format) {
	if (!isValidSlug(slug)) {
		console.error(chalk.red(`Invalid slug: ${slug}`));
		process.exit(1);
	}
	const p = planStatus(slug, cwd);
	if (format === "json") {
		console.log(JSON.stringify(p));
		process.exit(p.state === "approved" ? 0 : 1);
	}
	const color =
		p.state === "approved"
			? chalk.green
			: p.state === "denied"
				? chalk.red
				: chalk.yellow;
	console.log(`${slug}: ${color(p.state)}`);
	if (approvalNote(p)) {
		console.log(
			chalk.dim(`  ${approvalNote(p)} — run \`badi plan approve ${slug}\``),
		);
	}
	if (p.reason) console.log(chalk.dim(`  Reason: ${p.reason}`));
	process.exit(p.state === "approved" ? 0 : 1);
}

function cmdApprove(slug, cwd) {
	if (!isValidSlug(slug)) {
		console.error(chalk.red(`Invalid slug: ${slug}`));
		process.exit(1);
	}
	const dir = plansDir(cwd);
	const md = join(dir, `${slug}.md`);
	const ap = join(dir, `${slug}.approved`);
	const dn = join(dir, `${slug}.denied`);
	// Approval is bound to the plan's content, so there has to be a plan.
	const approved = recordPlanApproval(md);
	if (!approved) {
		console.error(
			chalk.red(`No plan file to approve: ${md} (must be a regular file)`),
		);
		process.exit(1);
	}
	try {
		removeEntry(dn);
		replaceMarker(ap, `${new Date().toISOString()}\n`);
	} catch (e) {
		// A command that failed must not leave an approval on record.
		try {
			removePlanApproval(md);
		} catch {}
		throw e;
	}
	console.log(chalk.green(`Approved: ${slug}`));
	// Says which content the approval covers, so it can be checked against
	// what was reviewed.
	console.log(
		chalk.dim(
			`  ${md}  ${approved.size} bytes  sha256 ${approved.sha256.slice(0, 12)}`,
		),
	);
	const { hidden } = revealHiddenChars(approved.content);
	if (hidden > 0) {
		console.error(
			chalk.yellow(
				`Warning: the approved plan contains ${hiddenChars(hidden)} that a terminal does not display. \`badi plan show ${slug}\` on a terminal shows them as \\xNN or \\u{NNNN}; \`badi plan reset ${slug}\` withdraws the approval.`,
			),
		);
	}
}

function cmdDeny(slug, reason, cwd) {
	if (!isValidSlug(slug)) {
		console.error(chalk.red(`Invalid slug: ${slug}`));
		process.exit(1);
	}
	const dir = plansDir(cwd);
	ensureDir(dir);
	const md = join(dir, `${slug}.md`);
	const ap = join(dir, `${slug}.approved`);
	const dn = join(dir, `${slug}.denied`);
	const failures = [];
	// The .denied marker goes first and outranks everything else, so the plan
	// reads as denied from here on whatever happens to the steps below.
	try {
		replaceMarker(dn, `${new Date().toISOString()}\n${reason || ""}`);
	} catch (e) {
		failures.push(`.denied marker not written: ${e.message}`);
	}
	// Tried even when the marker failed: the record is what makes a plan
	// approved, so forgetting it is the part of a denial that matters most.
	let recordGone = false;
	try {
		removePlanApproval(md);
		recordGone = true;
	} catch (e) {
		failures.push(`approval record not removed: ${e.message}`);
	}
	// The .approved marker only goes once the record behind it is gone. With
	// the marker removed and the record still there, nothing in the project
	// would show that the plan can come back as approved.
	if (recordGone) {
		try {
			removeEntry(ap);
		} catch (e) {
			failures.push(`.approved marker not removed: ${e.message}`);
		}
	}
	if (failures.length > 0) {
		console.error(chalk.red(`Deny incomplete: ${slug}`));
		for (const f of failures) console.error(chalk.red(`  ${f}`));
		process.exit(1);
	}
	console.log(chalk.red(`Denied: ${slug}${reason ? ` — ${reason}` : ""}`));
}

function cmdReset(slug, cwd) {
	if (!isValidSlug(slug)) {
		console.error(chalk.red(`Invalid slug: ${slug}`));
		process.exit(1);
	}
	const dir = plansDir(cwd);
	const ap = join(dir, `${slug}.approved`);
	const dn = join(dir, `${slug}.denied`);
	let removed = 0;
	// Record first: if it cannot be removed the markers stay, and the plan
	// does not turn into one that looks reset but is still approved.
	removePlanApproval(join(dir, `${slug}.md`));
	if (removeEntry(ap)) removed++;
	if (removeEntry(dn)) removed++;
	console.log(chalk.dim(`Reset: ${slug} (${removed} markers removed)`));
}

export function runPlan(args) {
	const sub = args[0];
	const cwd = process.cwd();

	if (!sub || sub === "--help" || sub === "-h") {
		printHelp();
		return;
	}

	switch (sub) {
		case "list":
			return cmdList(cwd);
		case "new":
			return cmdNew(args[1], cwd);
		case "show":
			return cmdShow(args[1], cwd);
		case "status": {
			const format = args.includes("--format")
				? args[args.indexOf("--format") + 1]
				: null;
			return cmdStatus(args[1], cwd, format);
		}
		case "approve":
			return cmdApprove(args[1], cwd);
		case "deny": {
			// reason: everything after the 2nd argument (joined with spaces)
			const reason = args
				.slice(2)
				.filter((a) => !a.startsWith("--"))
				.join(" ");
			return cmdDeny(args[1], reason, cwd);
		}
		case "reset":
			return cmdReset(args[1], cwd);
		default:
			console.error(chalk.red(`Unknown plan command: ${sub}`));
			printHelp();
			process.exit(1);
	}
}

// Export for test
// basename re-export (to keep tests simple)
export { basename, isValidSlug, plansDir };
