// A private, throwaway working directory outside the project, for a child
// process that would otherwise obey files it finds in the project.

import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * The environment for npm or npx started in such a directory. npm hands its
 * configuration, a project's .npmrc included, to the scripts it runs as
 * lower-case npm_config_* variables. When badi was started from a script they
 * would bring the project's settings along after all, so they are left out.
 * The user's own NPM_CONFIG_* variables and ~/.npmrc still apply.
 */
export function npmEnv(env = process.env) {
	if (!env.npm_lifecycle_event && !env.npm_config_local_prefix) return env;
	return Object.fromEntries(
		Object.entries(env).filter(([key]) => !key.startsWith("npm_config_")),
	);
}

// <config>/badi/work, or null when it is not a real directory of the user's
// that nobody else can write to. A relative XDG_CONFIG_HOME is invalid by its
// specification, and would point into the project.
function parentDir() {
	const xdg = process.env.XDG_CONFIG_HOME;
	const config = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
	const parent = join(config, "badi", "work");
	try {
		mkdirSync(parent, { recursive: true, mode: 0o700 });
		const st = lstatSync(parent);
		if (!st.isDirectory()) return null;
		// Windows has neither owner ids nor these mode bits.
		const uid = process.getuid?.();
		if (uid !== undefined && (st.uid !== uid || st.mode & 0o022)) return null;
		return parent;
	} catch {
		return null;
	}
}

/**
 * Run `task(dir)` with a new directory that is removed afterwards, whatever
 * happens. It holds only an empty package.json: npm looks for its project
 * upwards from the working directory and stops at the first one.
 */
export function withPrivateDir(task) {
	let dir;
	try {
		dir = mkdtempSync(join(parentDir() ?? tmpdir(), "run-"));
	} catch {
		// A config directory that cannot be written to.
		dir = mkdtempSync(join(tmpdir(), "badi-run-"));
	}
	try {
		writeFileSync(join(dir, "package.json"), "{}\n");
		return task(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
