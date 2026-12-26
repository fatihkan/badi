// Reading, writing and deleting inside a project whose content is untrusted.
//
// A repository can carry symbolic links: git stores them, so a clone, a pull
// or a merged pull request can put one anywhere in the project. A plain write
// or delete follows such a link and lands wherever it points. The rule here:
//
//   Between the project root and the target no path component is a symbolic
//   link, and the target itself is never read, written, appended to,
//   truncated or deleted THROUGH a link.
//
// A link that stays inside the project is refused like any other. The root is
// the user's own choice: it may be, or sit behind, a link, and is resolved
// with the OS realpath on every call. Everything below it is checked by lstat.
//
// Not covered: a process that swaps a directory for a link between the check
// and the write. The threat is what the repository contains, not a program
// already running on the machine. Where the platform has O_NOFOLLOW (not
// Windows) the kernel also refuses a link at the target's own name.
//
// ─── API ───
//
// `root` is the project directory; it has to exist. `rel` is a path below it
// with "/" (on Windows also "\") as separator; "." segments are dropped.
// Absolute paths, ".." segments, NUL and the empty string are rejected. An
// absolute path you already have goes through toProjectRel() first. All
// functions are synchronous.
//
// projectDir(root, rel, { create = false })
//     -> absolute path of the directory, or null when it (or a parent) is
//        absent. With create, missing levels are made one at a time and it
//        never returns null. `rel` may be "." (the root).
//        Throws LINK, NOT_A_DIRECTORY.
// projectEntry(root, rel)
//     -> "file" | "dir" | "link" | "other" | null (absent). Describes the entry
//        itself, so a dangling link is "link". Use it instead of existsSync.
//        Throws LINK, NOT_A_DIRECTORY for a parent only.
// writeProjectFile(root, rel, data, { ifExists = "replace", mode })
//     -> "created" | "replaced". Creates missing parent directories.
//        ifExists "replace": a file or link at the name is replaced by a new
//        regular file (temporary file, then rename); a link's target is not
//        touched. ifExists "refuse": throws EXISTS for anything at the name,
//        a dangling link included.
//        mode: exact permission bits. Without it a replaced regular file keeps
//        its own, and a new file gets 0666 less the umask.
//        Throws LINK, NOT_A_DIRECTORY (parents), EXISTS, NOT_A_FILE (a
//        directory or special file is at the name).
//        To refuse a link at the name instead of replacing it, read the file
//        with readProjectText() or ask projectEntry() first. Code that
//        rewrites a file it has read gets this for free.
// appendProjectFile(root, rel, data, { mode })
//     -> "created" | "appended". Creates missing parent directories; `mode`
//        applies to a new file only. Throws LINK (also for a link at the
//        name), NOT_A_DIRECTORY, NOT_A_FILE.
// copyIntoProject(root, rel, src, { ifExists, mode })
//     -> as writeProjectFile. `src` is a TRUSTED path (the badi package, the
//        user's home) and is read as is, links included. `mode` defaults to
//        the permission bits of `src`.
// copyWithinProject(root, fromRel, toRel, { ifExists, mode, maxBytes })
//     -> as writeProjectFile. For a source that is project content: it is read
//        under the same rule as readProjectText. Throws NOT_FOUND when it is
//        absent, and TOO_LARGE.
// removeProjectFile(root, rel)
//     -> true, or false when nothing was there. A link at the name is itself
//        unlinked. Throws LINK, NOT_A_DIRECTORY (parents), NOT_A_FILE (a
//        directory is at the name).
// removeProjectTree(root, rel)
//     -> true, or false when nothing was there. A link at the name, and every
//        link inside the tree, is itself unlinked and never descended into.
//        Throws LINK (parents), NOT_A_DIRECTORY (also for a file at the name).
//        The root itself cannot be removed (BAD_PATH).
// readProjectText(root, rel, { maxBytes = 10 MiB })
//     -> the UTF-8 text, or null when the file or a parent is absent.
//        Throws LINK (also for a link at the name), NOT_A_DIRECTORY,
//        NOT_A_FILE, TOO_LARGE.
// readProjectBytes(root, rel, { maxBytes })
//     -> the same as a Buffer, for a file whose other bytes must survive.
// listProjectDir(root, rel)
//     -> [{ name, type }] sorted by name, `type` as in projectEntry, or null
//        when the directory is absent. `rel` may be ".". Throws LINK,
//        NOT_A_DIRECTORY.
// printable(text)
//     -> `text` with control and invisible characters escaped, for output.
// toProjectRel(root, path)
//     -> `path` (absolute, or relative to the root) as a `rel`; "." for the
//        root. Links above the root may be spelled either way. Links below it
//        stay in the result unresolved and unchecked. Throws OUTSIDE.
// ProjectFsError
//     the only error class thrown here. `code` is one of the below, `path` the
//     offending path relative to the project, `message` starts with that path
//     (control and invisible characters escaped) and can be printed as is.
//       LINK             a parent, or the target where noted, is a link
//       OUTSIDE          the path is absolute or has a ".." segment
//       BAD_PATH         empty, NUL, not a string, or names the root where a
//                        file or a removable directory is needed
//       NOT_A_DIRECTORY  a parent, or a directory argument, is something else
//       NOT_A_FILE       the target is a directory or a special file
//       EXISTS           ifExists "refuse" and something is at the name
//       NOT_FOUND        the source of copyWithinProject is absent
//       TOO_LARGE        the file is larger than maxBytes
//       IO               any other failure (permissions, disk full, a root or
//                        trusted source that cannot be read); `cause` holds
//                        the original error

import { randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isInside, osRealpath, realDir } from "./watchers/safe-fs.js";

const WINDOWS = process.platform === "win32";
// Neither exists on Windows; there the lstat checks are all there is.
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

/** Text of the project for the terminal: a file name can hold line breaks and
 * terminal escape sequences. */
export function printable(path) {
	return String(path).replace(
		/[\p{C}\p{Zl}\p{Zp}]/gu,
		(ch) => `\\u{${ch.codePointAt(0).toString(16).toUpperCase()}}`,
	);
}

export class ProjectFsError extends Error {
	/**
	 * @param {string} code  see the list at the top of this file
	 * @param {string} path  the offending path, relative to the project
	 * @param {string} reason  completes the sentence that starts with the path
	 * @param {{cause?: unknown}} [options]
	 */
	constructor(code, path, reason, options) {
		super(`${printable(path) || '""'} ${reason}`, options);
		this.name = "ProjectFsError";
		this.code = code;
		this.path = path;
	}
}

const linkError = (rel) =>
	new ProjectFsError(
		"LINK",
		rel,
		"is a symbolic link; badi does not follow links inside a project",
	);
const notADirectory = (rel) =>
	new ProjectFsError("NOT_A_DIRECTORY", rel, "is not a directory");
const notAFile = (rel) =>
	new ProjectFsError("NOT_A_FILE", rel, "is not a regular file");
const tooLarge = (rel, maxBytes) =>
	new ProjectFsError("TOO_LARGE", rel, `is larger than ${maxBytes} bytes`);

// Run a file system step; what it throws becomes an IO error about `rel`.
function io(rel, action, step) {
	try {
		return step();
	} catch (e) {
		if (e instanceof ProjectFsError) throw e;
		throw new ProjectFsError(
			"IO",
			rel,
			`cannot be ${action} (${e?.code || e?.message || "unknown error"})`,
			{ cause: e },
		);
	}
}

/** The segments of `rel`; [] stands for the root. */
function segmentsOf(rel) {
	if (typeof rel !== "string" || rel === "") {
		throw new ProjectFsError("BAD_PATH", String(rel), "is not a usable path");
	}
	if (rel.includes("\0")) {
		throw new ProjectFsError("BAD_PATH", rel, "contains a NUL character");
	}
	if (isAbsolute(rel)) {
		throw new ProjectFsError(
			"OUTSIDE",
			rel,
			"is an absolute path, not one inside the project",
		);
	}
	const parts = rel
		.split(WINDOWS ? /[\\/]/ : "/")
		.filter((p) => p !== "" && p !== ".");
	if (parts.includes("..")) {
		throw new ProjectFsError(
			"OUTSIDE",
			rel,
			'contains a ".." segment and could leave the project',
		);
	}
	// "C:name" is relative to another drive's current directory, and
	// "name:stream" an alternate stream of a file.
	if (WINDOWS && parts.some((p) => p.includes(":"))) {
		throw new ProjectFsError("BAD_PATH", rel, 'contains a ":"');
	}
	return parts;
}

function realRoot(root) {
	return io(String(root), "used as the project directory", () => {
		const real = osRealpath(root);
		if (!lstatSync(real).isDirectory()) throw new Error("not a directory");
		return real;
	});
}

/** lstat (the entry itself, never what a link names), or null if absent. */
function lstatOrNull(path, rel) {
	return io(
		rel,
		"checked",
		() => lstatSync(path, { throwIfNoEntry: false }) ?? null,
	);
}

/**
 * Walk from the root down `parts`. Returns the absolute path, or null when a
 * level is absent and `create` is not set. Nothing is created before every
 * level that already exists has been checked: below an absent one there is
 * nothing left to find.
 */
function walk(real, parts, create) {
	let path = real;
	for (let i = 0; i < parts.length; i++) {
		path = join(path, parts[i]);
		const rel = parts.slice(0, i + 1).join("/");
		let st = lstatOrNull(path, rel);
		if (!st) {
			if (!create) return null;
			io(rel, "created", () => {
				try {
					mkdirSync(path);
				} catch (e) {
					// Another run may have made it; the lstat decides.
					if (e?.code !== "EEXIST") throw e;
				}
			});
			st = lstatOrNull(path, rel);
		}
		if (st?.isSymbolicLink()) throw linkError(rel);
		if (!st?.isDirectory()) throw notADirectory(rel);
	}
	return path;
}

/**
 * Resolve the place of a file: { path, dir, rel, stat }, where `stat` is the
 * lstat of whatever is at the name now, or null. `dir` is null when the parent
 * is absent (never with `create`).
 */
function locate(root, rel, create = false) {
	const parts = segmentsOf(rel);
	if (parts.length === 0) {
		throw new ProjectFsError("BAD_PATH", rel, "names the project directory");
	}
	const shown = parts.join("/");
	const dir = walk(realRoot(root), parts.slice(0, -1), create);
	if (dir === null) return { path: null, dir, rel: shown, stat: null };
	const path = join(dir, parts[parts.length - 1]);
	return { path, dir, rel: shown, stat: lstatOrNull(path, shown) };
}

function typeOf(stat) {
	if (stat.isSymbolicLink()) return "link";
	if (stat.isDirectory()) return "dir";
	return stat.isFile() ? "file" : "other";
}

function unlinkQuietly(path) {
	try {
		unlinkSync(path);
	} catch {
		/* nothing left to clean up */
	}
}

// Create `path`, which must not exist (O_EXCL does not follow a link, dangling
// or not), and fill it. A file that could not be filled is removed again.
function createExclusive(path, data, mode) {
	const fd = openSync(path, "wx", mode ?? 0o666);
	try {
		writeFileSync(fd, data);
		// Past the umask. Windows knows only the read-only bit.
		if (mode !== undefined && !WINDOWS) fchmodSync(fd, mode);
	} catch (e) {
		closeSync(fd);
		unlinkQuietly(path);
		throw e;
	}
	closeSync(fd);
}

const tempName = (dir) =>
	join(dir, `.badi-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);

// rename() swaps the directory entry, so a link at `path` is replaced instead
// of written through. Windows alone refuses that while another process holds
// the old file open or when it is read-only; there the old entry is moved
// aside first, and moved back if the new one still cannot take its place.
function moveIntoPlace(tmp, path, dir) {
	try {
		renameSync(tmp, path);
	} catch (e) {
		if (!WINDOWS) throw e;
		const aside = tempName(dir);
		renameSync(path, aside);
		try {
			renameSync(tmp, path);
		} catch (again) {
			renameSync(aside, path);
			throw again;
		}
		unlinkQuietly(aside);
	}
}

/** Text or bytes of a file reached without links; null when absent. */
function readBytes(root, rel, maxBytes) {
	const at = locate(root, rel);
	if (!at.stat) return null;
	if (at.stat.isSymbolicLink()) throw linkError(at.rel);
	if (!at.stat.isFile()) throw notAFile(at.rel);
	return io(at.rel, "read", () => {
		const fd = openSync(at.path, constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
		try {
			const st = fstatSync(fd);
			if (!st.isFile()) throw notAFile(at.rel);
			if (st.size > maxBytes) throw tooLarge(at.rel, maxBytes);
			// One byte more than expected shows a file that is still growing.
			const chunks = [];
			let total = 0;
			for (;;) {
				const buf = Buffer.allocUnsafe(Math.max(st.size - total, 0) + 1);
				const n = readSync(fd, buf, 0, buf.length, null);
				if (n === 0) break;
				total += n;
				if (total > maxBytes) throw tooLarge(at.rel, maxBytes);
				chunks.push(buf.subarray(0, n));
			}
			return { bytes: Buffer.concat(chunks), mode: st.mode & 0o777 };
		} finally {
			closeSync(fd);
		}
	});
}

// The functions below are described at the top of this file.

export function toProjectRel(root, path) {
	const abs = resolve(root, path);
	const real = realDir(root);
	// The caller's path may be spelled through the link the root sits behind,
	// or already resolved.
	for (const base of [resolve(root), real]) {
		if (abs === base) return ".";
		if (isInside(base, abs)) return relative(base, abs).split(sep).join("/");
	}
	// Or spelled through another link above the root (/tmp for /private/tmp). The
	// topmost directory on the way that is the root counts: what follows it is
	// kept as typed, so a link inside the project is still found and refused.
	let typedRoot = null;
	for (let dir = abs, last = null; dir !== last; dir = dirname(dir)) {
		if (realDir(dir) === real) typedRoot = dir;
		last = dir;
	}
	if (typedRoot !== null) {
		return relative(typedRoot, abs).split(sep).join("/") || ".";
	}
	throw new ProjectFsError("OUTSIDE", String(path), "is outside the project");
}

export function projectDir(root, rel, { create = false } = {}) {
	const parts = segmentsOf(rel);
	return walk(realRoot(root), parts, create);
}

export function projectEntry(root, rel) {
	const { stat } = locate(root, rel);
	return stat ? typeOf(stat) : null;
}

export function writeProjectFile(
	root,
	rel,
	data,
	{ ifExists = "replace", mode } = {},
) {
	if (ifExists !== "replace" && ifExists !== "refuse") {
		throw new TypeError(`ifExists: unknown value ${ifExists}`);
	}
	const exists = (shown) =>
		new ProjectFsError("EXISTS", shown, "already exists");
	// Refuse before a parent directory is created, not after.
	const before = locate(root, rel);
	if (before.stat && ifExists === "refuse") throw exists(before.rel);
	const at = before.stat ? before : locate(root, rel, true);
	return io(at.rel, "written", () => {
		if (!at.stat) {
			try {
				createExclusive(at.path, data, mode);
				return "created";
			} catch (e) {
				if (e?.code !== "EEXIST") throw e;
				// Placed there since the check.
				if (ifExists === "refuse") throw exists(at.rel);
			}
		}
		const stat = lstatOrNull(at.path, at.rel);
		if (stat && !stat.isFile() && !stat.isSymbolicLink()) {
			throw notAFile(at.rel);
		}
		// The mode of a link says nothing about the file that replaces it.
		const keep = stat?.isFile() ? stat.mode & 0o777 : undefined;
		const tmp = tempName(at.dir);
		createExclusive(tmp, data, mode ?? keep);
		try {
			moveIntoPlace(tmp, at.path, at.dir);
		} catch (e) {
			unlinkQuietly(tmp);
			throw e;
		}
		return "replaced";
	});
}

export function appendProjectFile(root, rel, data, { mode } = {}) {
	const at = locate(root, rel, true);
	return io(at.rel, "written", () => {
		let stat = at.stat;
		if (!stat) {
			try {
				createExclusive(at.path, data, mode);
				return "created";
			} catch (e) {
				if (e?.code !== "EEXIST") throw e;
				stat = lstatOrNull(at.path, at.rel);
			}
		}
		if (stat?.isSymbolicLink()) throw linkError(at.rel);
		if (!stat?.isFile()) throw notAFile(at.rel);
		// No O_CREAT: the file is there, and a link is not to be created through.
		const fd = openSync(
			at.path,
			constants.O_WRONLY | constants.O_APPEND | O_NOFOLLOW,
		);
		try {
			writeFileSync(fd, data);
		} finally {
			closeSync(fd);
		}
		return "appended";
	});
}

export function copyIntoProject(root, rel, src, { ifExists, mode } = {}) {
	const source = io(rel, `copied from ${printable(src)}`, () => {
		const fd = openSync(src, "r");
		try {
			return { bytes: readFileSync(fd), mode: fstatSync(fd).mode & 0o777 };
		} finally {
			closeSync(fd);
		}
	});
	return writeProjectFile(root, rel, source.bytes, {
		ifExists,
		mode: mode ?? source.mode,
	});
}

export function copyWithinProject(
	root,
	fromRel,
	toRel,
	{ ifExists, mode, maxBytes = DEFAULT_MAX_BYTES } = {},
) {
	const source = readBytes(root, fromRel, maxBytes);
	if (!source) throw new ProjectFsError("NOT_FOUND", fromRel, "does not exist");
	return writeProjectFile(root, toRel, source.bytes, {
		ifExists,
		mode: mode ?? source.mode,
	});
}

export function removeProjectFile(root, rel) {
	const at = locate(root, rel);
	if (!at.stat) return false;
	if (at.stat.isDirectory()) throw notAFile(at.rel);
	io(at.rel, "removed", () => unlinkSync(at.path));
	return true;
}

export function removeProjectTree(root, rel) {
	const at = locate(root, rel);
	if (!at.stat) return false;
	if (at.stat.isSymbolicLink()) {
		io(at.rel, "removed", () => unlinkSync(at.path));
		return true;
	}
	if (!at.stat.isDirectory()) throw notADirectory(at.rel);
	// rmSync unlinks a link it meets instead of descending into it.
	io(at.rel, "removed", () =>
		rmSync(at.path, { recursive: true, maxRetries: 3 }),
	);
	return true;
}

export function readProjectText(
	root,
	rel,
	{ maxBytes = DEFAULT_MAX_BYTES } = {},
) {
	return readBytes(root, rel, maxBytes)?.bytes.toString("utf-8") ?? null;
}

export function readProjectBytes(
	root,
	rel,
	{ maxBytes = DEFAULT_MAX_BYTES } = {},
) {
	return readBytes(root, rel, maxBytes)?.bytes ?? null;
}

export function listProjectDir(root, rel) {
	const dir = projectDir(root, rel);
	if (dir === null) return null;
	return io(rel, "listed", () =>
		readdirSync(dir, { withFileTypes: true })
			.map((e) => ({ name: e.name, type: typeOf(e) }))
			.sort((a, b) => (a.name < b.name ? -1 : 1)),
	);
}
