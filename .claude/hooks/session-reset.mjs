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

// Badi - Session Reset (SessionStart - New)
// Performs state cleanup and integrity checks when a new session starts.

import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
	appendLog,
	incidentLine,
	linkFreeDir,
	logPath,
	projectRoot,
	removeLinkFree,
	truncateLog,
} from "./_util.mjs";

// Everything this hook creates, trims or deletes sits under .claude, and a
// project can put a link anywhere in there. Each change goes through the
// link-free helpers of _util.mjs: where .claude, a directory below it or the
// file itself is a link, that one step is skipped and the rest still runs.

const root = projectRoot();
const logDir = join(root, ".claude", "logs");
const hooksDir = join(root, ".claude", "hooks");
const agentsDir = join(root, ".claude", "agents");

// ─── Create the standard directories ───
// One level at a time and only below real directories. A name that is taken
// (a link, a file) is left as it is; it used to stop the whole hook.
for (const d of [
	logDir,
	join(root, ".claude", "agent-memory"),
	join(root, ".claude", "backups"),
	join(root, ".claude", "skills"),
	join(root, ".claude", "workspace"),
	join(root, ".claude", "plugins"),
]) {
	linkFreeDir(d, { create: true });
}

// ─── Clean up old session leftovers ───
for (const f of [
	join(hooksDir, "__counter"),
	join(hooksDir, "quality-gate-active"),
	join(root, ".claude", ".compaction-occurred"),
]) {
	removeLinkFree(f);
}

// ─── Validate agent definitions ───
if (existsSync(agentsDir)) {
	for (const f of readdirSync(agentsDir)) {
		if (!f.endsWith(".md")) continue;
		const file = join(agentsDir, f);
		try {
			// A link to a device would be read without an end.
			const st = statSync(file);
			if (!st.isFile() || st.size > 4_000_000) continue;
			const firstLine = readFileSync(file, "utf-8").split("\n")[0];
			if (!firstLine.startsWith("---")) {
				appendLog(
					logPath("incident-log.md"),
					incidentLine(
						"SESSION-RESET",
						"WARN",
						`Agent frontmatter missing: ${f}`,
					),
				);
			}
		} catch {
			/* no-op */
		}
	}
}

// ─── Log rotation ───
const logsToTrim = [
	{ file: join(logDir, "audit-trail.md"), max: 5000, keep: 2000 },
	{ file: join(logDir, "usage.jsonl"), max: 1000, keep: 500 },
	{ file: join(logDir, "incident-log.md"), max: 500, keep: 250 },
	{ file: join(logDir, "failure-log.md"), max: 500, keep: 250 },
];
for (const { file, max, keep } of logsToTrim) {
	if (truncateLog(file, max, keep)) {
		appendLog(
			logPath("incident-log.md"),
			incidentLine(
				"SESSION-RESET",
				"INFO",
				`Log pruned: ${basename(file)} -> ${keep} lines`,
			),
		);
	}
}

// ─── Clean up old backups (keep last 50) ───
// lstat throughout: the walk goes into real directories only and collects
// regular files only, so a link is neither followed nor removed and nothing
// outside .claude/backups is ever a candidate.
const UPDATE_COPIES = "hooks-before-update-";
const backupDir = join(root, ".claude", "backups");
if (linkFreeDir(backupDir)) {
	const files = [];
	const walk = (dir, top) => {
		let entries = [];
		try {
			entries = readdirSync(dir);
		} catch {
			/* unreadable: nothing to prune here */
		}
		for (const entry of entries) {
			// The ignore rule that keeps backups out of git is not a backup.
			if (entry === ".gitignore") continue;
			// Hook copies saved by `badi update` are kept and pruned by
			// `badi update`: whatever carries that name at the top, and a
			// directory of that name inside a day directory (where they used
			// to be saved), which would otherwise lose single files.
			const updateCopy = entry.startsWith(UPDATE_COPIES);
			if (updateCopy && top) continue;
			const p = join(dir, entry);
			try {
				const s = lstatSync(p);
				if (s.isDirectory()) {
					if (!updateCopy) walk(p, false);
				} else if (s.isFile()) {
					files.push({ path: p, mtime: s.mtimeMs });
				}
			} catch {
				/* no-op */
			}
		}
	};
	walk(backupDir, true);
	if (files.length > 50) {
		files.sort((a, b) => a.mtime - b.mtime);
		const toRemove = files.slice(0, files.length - 50);
		for (const f of toRemove) {
			try {
				rmSync(f.path, { force: true });
			} catch {
				/* no-op */
			}
		}
	}
}

process.exit(0);
