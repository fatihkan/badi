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

// Badi - Dependency Audit (SessionStart - New)
// Security scan at session start, cached per project.
// NOTE: `npm/yarn/pnpm audit` contacts the package registry and sends it the
// package names and versions from the lockfile. Opt out with
// BADI_NO_DEP_AUDIT=1. (The other automatic network call is the CLI's update
// check — lib/update-check.js, BADI_NO_UPDATE_NOTIFIER=1.)

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	appendLog,
	auditNotRunText,
	auditTarget,
	configDir,
	incidentLine,
	isoTimestamp,
	logPath,
	projectRoot,
	runIsolatedAudit,
	timestamp,
	truncateLog,
	writeContextInjection,
} from "./_util.mjs";

// Opt-out: skip the audit (and its registry call) entirely.
if (process.env.BADI_NO_DEP_AUDIT) process.exit(0);

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
// A report is good for a day. A run that produced none is retried after an
// hour: soon enough to notice the registry is back, rare enough that an
// offline machine does not start a package manager at every session.
const TTL_MS = { ran: DAY_MS, failed: HOUR_MS };
const KEEP_ENTRIES_MS = 30 * DAY_MS;

const root = projectRoot();
// XDG_CONFIG_HOME-aware (finding #10).
const cacheDirPath = configDir("badi");
const cacheFile = join(cacheDirPath, "dep-audit-cache.json");

// Which lockfile, by the same regular-file rule the audit itself applies: a
// lockfile that is a link is reported, never followed, hashed or cached.
const target = auditTarget(root);
if (!target) process.exit(0);
const { manager } = target;

// One entry per project root: { version: 2, projects: { "<root>": entry } }.
// The older file held a single entry for every project, so one project's
// result and its one-hour message throttle silenced the next project. A file
// in that shape is read as empty.
function readProjects() {
	try {
		const data = JSON.parse(readFileSync(cacheFile, "utf-8"));
		const projects = data?.version === 2 ? data.projects : null;
		if (projects && typeof projects === "object" && !Array.isArray(projects)) {
			return projects;
		}
	} catch {
		/* missing or corrupt: start empty */
	}
	return {};
}

const now = Date.now();
const projects = readProjects();
const cached = Object.hasOwn(projects, root) ? projects[root] : null;
const entry = cached && typeof cached === "object" ? cached : null;
const lastInjectedAt = Number(entry?.lastInjectedAt) || 0;

function writeEntry(fields) {
	const kept = Object.entries(projects).filter(([key, value]) => {
		const age = now - new Date(value?.lastCheck).getTime();
		// An unreadable date gives NaN, which fails the comparison and drops it.
		return key !== root && age < KEEP_ENTRIES_MS;
	});
	kept.push([
		root,
		{
			lastCheck: isoTimestamp(),
			lockHash: target.lockHash,
			manager,
			lastInjectedAt,
			...fields,
		},
	]);
	try {
		mkdirSync(cacheDirPath, { recursive: true });
		// Sessions in two projects can start together; a rename never leaves a
		// half-written file for the other one to read.
		const tmp = `${cacheFile}.${process.pid}.tmp`;
		writeFileSync(
			tmp,
			`${JSON.stringify({ version: 2, projects: Object.fromEntries(kept) })}\n`,
			"utf-8",
		);
		renameSync(tmp, cacheFile);
	} catch {
		/* the cache is an optimisation; the result is still logged below */
	}
}

let result;
if (target.reason) {
	result = { status: "skipped", reason: target.reason };
} else {
	if (entry && entry.lockHash === target.lockHash) {
		const age = now - new Date(entry.lastCheck).getTime();
		if (age >= 0 && age < (TTL_MS[entry.status] ?? 0)) process.exit(0);
	}
	// Never inside the project. The package manager gets an empty directory
	// of its own holding only the lockfile and dependency-only manifests (see
	// runIsolatedAudit in _util.mjs), so nothing the repository carries
	// (.yarnrc yarn-path, .pnpmfile.cjs, .npmrc, a packageManager pin) is
	// loaded or executed.
	result = runIsolatedAudit(root, manager);
}

const ts = timestamp();
const auditLog = logPath("dependency-audit.md");
// A skip is not cached, so it is logged at every session start. Nothing else
// trims this file, so it is kept to a bounded size here.
const logAudit = (line) => {
	appendLog(auditLog, line);
	truncateLog(auditLog, 500, 250);
};

if (result.status !== "ran") {
	// No report is not a clean report: nothing is recorded as 0/0. A skip is
	// decided without starting anything, so it costs nothing to decide again
	// and is not cached at all.
	logAudit(`- \`${ts}\` | ${manager} | ${auditNotRunText(result)}`);
	if (result.status === "failed") {
		writeEntry({ status: "failed", critical: null, high: null });
	}
	process.exit(0);
}

const { critical, high, partial } = result;
// At most one message an hour per project (reduces context noise).
const shouldInject =
	(critical > 0 || high > 0) && now - lastInjectedAt > HOUR_MS;

writeEntry({
	status: "ran",
	critical,
	high,
	lastInjectedAt: shouldInject ? now : lastInjectedAt,
});

logAudit(
	`- \`${ts}\` | ${manager} | Critical: ${critical} | High: ${high}${
		partial ? ` | partial (${result.reason})` : ""
	}`,
);

if (critical > 0) {
	appendLog(
		logPath("incident-log.md"),
		incidentLine(
			"DEPENDENCY-AUDIT",
			"CRITICAL",
			`${critical} critical vulnerabilities`,
		),
	);
}

// The text reaches the agent, and the counts come from a lockfile the
// repository controls. So it states what was found and where the check ran,
// and names no command: a package manager started in the project loads the
// very files the isolated run keeps away from it.
if (shouldInject) {
	writeContextInjection(
		`[badi:dependency-audit] ${critical} critical / ${high} high advisories for the lockfile ` +
			`(${manager}, checked on an isolated copy outside the project${
				partial ? "; part of the project was left out, see the hook log" : ""
			}). Ask the user before running a package-manager command in this repository.`,
		"SessionStart",
	);
}

process.exit(0);
