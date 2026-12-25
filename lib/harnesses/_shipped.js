import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { PKG_ROOT } from "../cli.js";

// What `init` / `update` may copy out of the package's own .claude/ directory.
//
// In an npm install that directory holds only what the tarball ships. In a
// source checkout (node bin/badi.js, npm link, an image built from the repo)
// it also holds the checkout's working state: hook logs, file backups, agent
// memory, workspace notes, local permission settings. A plain recursive copy
// carried all of that into the target project.
//
// package.json "files" already is the list of what ships, so it is also the
// list of what gets installed: a checkout now installs what the tarball would.

// Watcher templates behind `badi agent create --template`. Named one by one
// because they are not in package.json "files": a checkout has always
// installed them, and other watcher files in a checkout are not templates.
const CHECKOUT_TEMPLATES = [
	"watchers/project-health.md",
	"watchers/deploy-watchdog.md",
];

// Hook runtime state. It lives inside a shipped directory, so the entries above
// include it. Negated entries in package.json "files" keep it out of the
// tarball (.npmignore does not act against that list); this keeps it out of the
// copy, which reads only the positive entries.
const RUNTIME_STATE = ["hooks/__counter", "hooks/quality-gate-active"];

const CLAUDE_PREFIX = ".claude/";

/**
 * Paths under .claude/ that ship, relative to .claude/ and without a trailing
 * slash. Throws when package.json cannot be read: copying everything is the
 * failure this module exists to prevent, so there is no permissive fallback.
 */
export function shippedClaudeEntries(pkgRoot = PKG_ROOT) {
	let files;
	try {
		files = JSON.parse(
			readFileSync(resolve(pkgRoot, "package.json"), "utf-8"),
		).files;
	} catch (e) {
		throw new Error(
			`Cannot read the shipped file list from package.json: ${e.message}`,
		);
	}
	const entries = (Array.isArray(files) ? files : [])
		.filter((f) => typeof f === "string" && f.startsWith(CLAUDE_PREFIX))
		.map((f) => f.slice(CLAUDE_PREFIX.length).replace(/\/+$/, ""))
		.filter(Boolean);
	if (entries.length === 0) {
		throw new Error('package.json "files" lists nothing under .claude/');
	}
	return [...entries, ...CHECKOUT_TEMPLATES];
}

/**
 * Build `isShipped(relativePath)` for paths relative to .claude/. True for a
 * shipped entry, anything inside a shipped directory, and any directory that
 * leads to a shipped entry (so the copy can descend into it).
 */
export function makeShippedFilter(entries = shippedClaudeEntries()) {
	return function isShipped(relativePath) {
		const p = relativePath.split(sep).join("/");
		if (RUNTIME_STATE.includes(p)) return false;
		return entries.some(
			(e) => p === e || p.startsWith(`${e}/`) || e.startsWith(`${p}/`),
		);
	};
}
