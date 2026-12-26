#!/usr/bin/env node
// Badi v1.27+ defensive fail-safe (#162): runtime errors -> exit 0; set BADI_HOOK_DEBUG=1 for stderr.
const _badiFailSafe = (e) => {
	if (process.env.BADI_HOOK_DEBUG) {
		try {
			process.stderr.write(`[badi-hook] ${e?.message || e}\n`);
		} catch {}
	}
	process.exit(0);
};
process.on("uncaughtException", _badiFailSafe);
process.on("unhandledRejection", _badiFailSafe);

// Badi v1.30+ — Plan Injection Hook
//
// Fires on UserPromptSubmit and injects the markdown of approved plans in
// `.claude/plans/` into Claude's context.
//
// What makes a plan approved is the record `badi plan approve` writes into
// the user's config directory (<config>/badi/plan-approvals/), bound to this
// project and to the plan's content. The `<slug>.approved` marker next to the
// plan only says where to look: it is a file in the repository, so it can
// arrive with a clone or a pull, and its content is never used. A plan with a
// marker but no record, or one edited after it was approved, is not injected
// until `badi plan approve <slug>` is run again.
//
// Configuration (env override):
//   BADI_PLAN_INJECT_MAX_BYTES   Total injection cap (default 50KB)
//   BADI_PLAN_INJECT_MAX_PLANS   Inject at most N plans (default 3)
//   BADI_PLAN_INJECT_OFF         fully off with '1' / 'true' / 'off'
//   BADI_HOOK_DEBUG              stderr trace (which plans were skipped and why,
//                                how many were injected, how many bytes)
//
// Design notes:
//   - denied / pending plans are not injected; a `<slug>.denied` marker
//     outranks `<slug>.approved`
//   - the plan is read once: the text that is injected is the text whose
//     hash matched the approval record
//   - exit silently when there are no plans (no-op)
//   - A3 fix: the "</active-plan>" literal inside a plan body is escaped
//     (prevents the XML-ish wrapper from closing early).
//   - B2 fix: default cap 200KB -> 50KB (about 6% of Claude's context).

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	linkFreeDir,
	PLAN_SLUG_RE,
	projectRoot,
	readApprovedPlan,
	writeContextInjection,
} from "./_util.mjs";

const OFF =
	process.env.BADI_PLAN_INJECT_OFF === "1" ||
	process.env.BADI_PLAN_INJECT_OFF === "true" ||
	process.env.BADI_PLAN_INJECT_OFF === "off";

const MAX_PLANS_TO_INJECT = Number.isFinite(
	Number(process.env.BADI_PLAN_INJECT_MAX_PLANS),
)
	? Math.max(1, Number(process.env.BADI_PLAN_INJECT_MAX_PLANS))
	: 3;

const MAX_TOTAL_BYTES = Number.isFinite(
	Number(process.env.BADI_PLAN_INJECT_MAX_BYTES),
)
	? Math.max(1024, Number(process.env.BADI_PLAN_INJECT_MAX_BYTES))
	: 50 * 1024;

function trace(msg) {
	if (process.env.BADI_HOOK_DEBUG) {
		try {
			process.stderr.write(`[plan-inject] ${msg}\n`);
		} catch {}
	}
}

// lstat, so a link counts as an entry whatever it points at.
function entryStat(path) {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

// Plans that carry an `.approved` marker, newest first. The marker only
// nominates a plan; whether it is approved is decided where it is read.
function listMarkedPlans(plansDir) {
	// Not through a link at .claude or .claude/plans, wherever it leads.
	if (!linkFreeDir(plansDir)) {
		if (entryStat(plansDir)) trace("skip all: a link leads to .claude/plans");
		return [];
	}
	const out = [];
	for (const f of readdirSync(plansDir)) {
		if (!f.endsWith(".approved")) continue;
		const slug = f.slice(0, -".approved".length);
		// The slug ends up inside the injected wrapper; only the shape
		// `badi plan` itself creates is accepted.
		if (!PLAN_SLUG_RE.test(slug)) continue;
		// `badi plan deny` writes this marker before anything else, so a
		// denial holds even when the rest of it could not be completed.
		if (entryStat(join(plansDir, `${slug}.denied`))) {
			trace(`skip ${slug}: denied`);
			continue;
		}
		const md = join(plansDir, `${slug}.md`);
		const st = entryStat(md);
		if (!st) continue;
		out.push({ slug, mdPath: md, mtimeMs: st.mtimeMs });
	}
	out.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return out;
}

// A3 fix: escape "</active-plan>" literals so the Claude parser does not
// close early. One-way escape — looks identical in display.
function escapePlanBody(body) {
	return body.replace(/<\/active-plan>/gi, "</ active-plan>");
}

function buildInjection(plans) {
	if (plans.length === 0) return null;
	const blocks = [];
	let totalBytes = 0;
	for (const p of plans) {
		if (blocks.length >= MAX_PLANS_TO_INJECT) break;
		// One read. `content` is the text whose hash matched the approval the
		// user recorded; reading the file again here could return other text.
		const plan = readApprovedPlan(p.mdPath);
		if (plan.state !== "valid") {
			trace(`skip ${p.slug}: local approval ${plan.state}`);
			continue;
		}
		const block = [
			`<active-plan slug="${p.slug}" state="approved"${plan.approvedAt ? ` approved-at="${plan.approvedAt}"` : ""}>`,
			escapePlanBody(plan.content).trim(),
			"</active-plan>",
		].join("\n");
		if (totalBytes + block.length > MAX_TOTAL_BYTES) {
			trace(
				`cap reached at ${blocks.length}/${plans.length} plans (${totalBytes} bytes)`,
			);
			break;
		}
		blocks.push(block);
		totalBytes += block.length;
	}
	if (blocks.length === 0) return null;
	const header =
		blocks.length === 1
			? "Approved active plan (badi plan):"
			: `Approved active plans (${blocks.length} — badi plan):`;
	trace(`injected ${blocks.length} plans, ${totalBytes} bytes`);
	return `${header}\n\n${blocks.join("\n\n")}`;
}

async function main() {
	if (OFF) {
		trace("disabled via BADI_PLAN_INJECT_OFF");
		process.exit(0);
	}
	const root = projectRoot();
	const plansDir = join(root, ".claude", "plans");
	const injection = buildInjection(listMarkedPlans(plansDir));
	if (injection) {
		writeContextInjection(injection);
	}
	process.exit(0);
}

main();
