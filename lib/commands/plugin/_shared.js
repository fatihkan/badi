import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chalk } from "../../cli.js";
import { listDirs } from "../../helpers.js";
import { printableMessage } from "../../watchers/printable.js";

/** .claude/plugins as a project path (see project-fs.js). */
export const PLUGINS = ".claude/plugins";

// Manifest fields and directory names come from the repository or from a
// downloaded plugin.
export const shown = printableMessage;

/** A manifest list for display; a field that is no list has no entries. */
export function shownList(value) {
	return Array.isArray(value) ? value.map(shown) : [];
}

export function pluginsDir(cwd) {
	return join(cwd || process.cwd(), ".claude", "plugins");
}

// A plugin name is one directory name: no separators (either kind, on every
// platform), no control characters, and no leading dot, which also covers "."
// and "..". Windows drops trailing dots and spaces, so those are refused too.
export function isPluginName(name) {
	return (
		typeof name === "string" &&
		// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
		/^[^./\\\s\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]*$/.test(name) &&
		!/[.\s]$/.test(name)
	);
}

/**
 * Directory of plugin `name` inside `dir`, or null when the name is not a plain
 * plugin name. Every subcommand that turns a name into a path goes through
 * here: remove deletes the result recursively.
 */
export function pluginPath(dir, name) {
	if (!isPluginName(name)) return null;
	const root = resolve(dir);
	const target = resolve(root, name);
	return dirname(target) === root ? target : null;
}

/** pluginPath, or an error message and exit 1. */
export function requirePluginPath(dir, name) {
	const target = pluginPath(dir, name);
	if (target) return target;
	// JSON.stringify keeps control characters off the terminal.
	console.error(
		chalk.red(
			`Invalid plugin name: ${JSON.stringify(name)}. Expected a plain directory name.`,
		),
	);
	process.exit(1);
}

export function loadAllPluginManifests(dir) {
	if (!existsSync(dir)) return [];
	const out = [];
	for (const sub of listDirs(dir)) {
		const manifestPath = join(dir, sub, "badi-plugin.json");
		if (!existsSync(manifestPath)) continue;
		try {
			const m = JSON.parse(readFileSync(manifestPath, "utf-8"));
			out.push({ ...m, _path: join(dir, sub) });
		} catch {
			// skip unreadable
		}
	}
	return out;
}
