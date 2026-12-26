import { dirname, join, resolve } from "node:path";
import { chalk } from "../../cli.js";
import {
	listProjectDir,
	ProjectFsError,
	projectDir,
	readProjectText,
} from "../../project-fs.js";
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

/**
 * The entries of .claude/plugins that are plugins: [{ name, manifest, problem }],
 * sorted by name. `manifest` is null when there is none or it is not JSON.
 * `problem` says which path was not read, for a plugin or a manifest that is a
 * symbolic link (or no regular file); nothing behind a link is looked at.
 * Throws when .claude or .claude/plugins itself is a link.
 */
export function readPlugins(cwd) {
	const out = [];
	for (const { name, type } of listProjectDir(cwd, PLUGINS) ?? []) {
		if (type !== "dir" && type !== "link") continue;
		const rel = `${PLUGINS}/${name}`;
		let manifest = null;
		let problem = null;
		try {
			if (type === "link") projectDir(cwd, rel); // throws, naming the link
			const text = readProjectText(cwd, `${rel}/badi-plugin.json`);
			if (text !== null) manifest = JSON.parse(text);
		} catch (e) {
			// Anything else is a manifest that is not JSON.
			if (e instanceof ProjectFsError) problem = e.message;
		}
		out.push({ name, manifest, problem });
	}
	return out;
}

/** { manifests, problems } of readPlugins(), for the checks over all plugins. */
export function loadAllPluginManifests(cwd) {
	const plugins = readPlugins(cwd);
	return {
		manifests: plugins
			.filter((p) => p.manifest)
			.map((p) => ({ ...p.manifest, _path: join(pluginsDir(cwd), p.name) })),
		problems: plugins.filter((p) => p.problem).map((p) => p.problem),
	};
}
