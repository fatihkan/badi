import { randomBytes } from "node:crypto";
import {
	mkdirSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Where badi keeps per-user watcher state, outside any project.
 *
 * BADI_STATE_HOME exists for the tests, which must not write into the real
 * config directory. It is read from the environment on every call, not once
 * at import, so that a test can set it after this module was loaded.
 *
 * It is not a setting for an installed watcher. A registered job does not see
 * it: the scheduler starts the job without the environment of the shell that
 * ran `badi agent install`. The job looks in the default location, so a pin
 * recorded elsewhere does not count for it, and a scheduled run without a
 * matching pin there is refused.
 */
export function stateHome() {
	return process.env.BADI_STATE_HOME || join(homedir(), ".config", "badi");
}

/**
 * Real path of `p` as the operating system resolves it. Throws when the path
 * does not resolve.
 *
 * Node's JS realpathSync resolves a symlink target lexically: "<link>/.." in
 * a target is collapsed without following <link>, while the OS follows it. A
 * containment check made on that answer can be about another file than the
 * one a read or write through the same path reaches. The native call asks the
 * OS.
 *
 * The native call does not work everywhere (a libc that needs /proc, some
 * Windows drive types). The JS answer is then used only when it is the very
 * file the OS reaches through the original path.
 */
export function osRealpath(p) {
	try {
		return realpathSync.native(p);
	} catch (nativeError) {
		try {
			const viaJs = realpathSync(p);
			const reached = statSync(p, { bigint: true });
			const named = statSync(viaJs, { bigint: true });
			if (reached.dev === named.dev && reached.ino === named.ino) return viaJs;
		} catch {
			// the path does not resolve either way
		}
		throw nativeError;
	}
}

/**
 * Real path of a directory that is trusted to exist (the project root). Falls
 * back to the lexical path, so callers always get something to compare with.
 */
export function realDir(dir) {
	try {
		return osRealpath(dir);
	} catch {
		return resolve(dir);
	}
}

/** `child` is strictly below `parent` (both already resolved). */
export function isInside(parent, child) {
	const rel = relative(parent, child);
	return (
		rel !== "" &&
		rel !== ".." &&
		!rel.startsWith(`..${sep}`) &&
		!isAbsolute(rel)
	);
}

function isInsideOrSame(parent, child) {
	return relative(parent, child) === "" || isInside(parent, child);
}

/**
 * Resolve the `path` of a file or log check.
 *
 * An absolute path is an explicit choice (a log that lives elsewhere) and is
 * used as written. A relative one must stay inside the project once links are
 * resolved: the repository can turn such a path into a link later, and the
 * watcher would then read a file elsewhere and copy lines of it into a report.
 *
 * Returns { refused: true }, or { path } where path is null when there is
 * nothing to read at that place.
 */
export function resolveCheckPath(cwd, checkPath) {
	const abs = resolve(cwd, checkPath);
	if (isAbsolute(checkPath)) return { path: abs };
	if (!isInsideOrSame(resolve(cwd), abs)) return { refused: true };
	let real;
	try {
		real = osRealpath(abs);
	} catch {
		return { path: null };
	}
	// The resolved path is what gets read, so a link swapped in after this
	// check is not followed.
	return isInsideOrSame(realDir(cwd), real)
		? { path: real }
		: { refused: true };
}

/**
 * Write a small state file so that a reader sees the old content or the new
 * one, never half of it: temporary name, then rename.
 */
export function writeFileAtomic(file, data, mode = 0o600) {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	writeFileSync(tmp, data, { mode, flag: "wx" });
	try {
		renameSync(tmp, file);
	} catch (e) {
		try {
			unlinkSync(tmp);
		} catch {
			// nothing left to clean up
		}
		// Windows refuses to rename over a file another process has open.
		if (e?.code !== "EPERM" && e?.code !== "EBUSY") throw e;
		writeFileSync(file, data, { mode });
	}
}
