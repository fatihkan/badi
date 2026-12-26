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

// Badi - Backup Before Write (PreToolUse - Async)
// Automatically creates a backup before file changes.

import { createHash } from "node:crypto";
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	readdirSync,
	realpathSync,
	rmSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	parse,
	relative,
	resolve,
	sep,
} from "node:path";
import {
	ignoreRuntimeDir,
	linkFreeDir,
	projectRoot,
	readStdinJson,
} from "./_util.mjs";

const input = await readStdinJson();
// NotebookEdit names its file in notebook_path.
const filePath =
	input.tool_input?.file_path ||
	input.tool_input?.path ||
	input.tool_input?.notebook_path ||
	"";

if (!filePath || !existsSync(filePath)) {
	process.exit(0);
}

// Never copy credential files. A backup is a second plaintext copy that
// outlives the edit, and the ignore rules written for the original (git,
// Docker, sync tools) do not cover a differently named .bak.
const SECRET_FILE =
	/^(\.env(\..+)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519))$|\.(pem|key|p12|pfx)$/i;
if (SECRET_FILE.test(basename(filePath))) {
	process.exit(0);
}

const root = projectRoot();

/** The path below the project, with `/`; null for a file outside of it. */
function insideProject(top, file) {
	const rel = relative(top, file);
	if (isAbsolute(rel) || /^\.\.([\\/]|$)/.test(rel)) return null;
	return rel.replaceAll("\\", "/");
}

/** The path with its links resolved, as it is when that fails. */
function real(path) {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** The path without links and in the spelling on disk, so that two compare. */
function canonical(path) {
	try {
		return realpathSync.native(path);
	} catch {
		return realpathSync(path);
	}
}

/**
 * Is `file` (absolute) a regular file that is reached from the project root
 * through real directories? A link in a project can name any file of the
 * user's, also a credential file under a harmless name, and opening a pipe
 * would wait for a writer. Links on the way to the project are not the
 * project's: only what lies below the root is held to this.
 */
function isPlainProjectFile(top, file) {
	try {
		const base = canonical(top);
		let at = parse(file).root;
		let below = false;
		for (const part of file.slice(at.length).split(sep).filter(Boolean)) {
			below ||= insideProject(base, canonical(at)) !== null;
			at = join(at, part);
			if (below && at !== file && !lstatSync(at).isDirectory()) return false;
		}
		return below && lstatSync(file).isFile();
	} catch {
		return false;
	}
}

// Throwaway files, and what the hooks write themselves, get no backup. Only the
// path inside the project says so: a project may itself live under /tmp. The
// root that git gives has no links in it, the path of the file may have some.
const file = resolve(filePath);
const inside = [
	insideProject(root, file),
	insideProject(real(root), join(real(dirname(file)), basename(file))),
].filter((path) => path !== null);
const skipped = /(^|\/)(\.claude\/(backups|logs)|tmp)\/|\.test-tmp-/;
const looked = inside.length ? inside : [file.replaceAll("\\", "/")];
if (looked.some((path) => skipped.test(path))) {
	process.exit(0);
}

if (!isPlainProjectFile(root, file)) {
	process.exit(0);
}

const backupsRoot = join(root, ".claude", "backups");

// One clock reading, local time for both parts: the day directory and the
// stamp in the file name have to agree (a UTC date beside a local time filed
// part of every day under the neighbouring date).
const d = new Date();
const pad = (n) => String(n).padStart(2, "0");
const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/**
 * A name that still fits in the usual limit of 255 bytes with the time stamp and
 * `.bak` behind it. A longer one is cut, and a hash of all of it keeps the
 * backups of two files apart.
 */
function shortName(name) {
	if (Buffer.byteLength(name) <= 230) return name;
	let kept = "";
	let bytes = 0;
	for (const char of name) {
		bytes += Buffer.byteLength(char);
		if (bytes > 200) break;
		kept += char;
	}
	const hash = createHash("sha256").update(name).digest("hex").slice(0, 12);
	return `${kept}~${hash}`;
}

ignoreRuntimeDir(backupsRoot);
const backupDir = join(backupsRoot, today);
// A project can make .claude, backups or the day directory a link, and a copy
// made through one lands wherever it points. No copy unless all of them are
// real directories (created here, one level at a time, when missing).
if (linkFreeDir(backupDir, { create: true })) {
	const name = shortName(basename(filePath));
	// COPYFILE_EXCL creates the file or fails, so whatever already has the
	// name (a link included) is never written through. A second backup within
	// the same second gets a numbered name instead of replacing the first.
	for (let n = 1; n <= 50; n++) {
		const suffix = n === 1 ? "" : `-${n}`;
		const dest = join(backupDir, `${name}.${stamp}${suffix}.bak`);
		try {
			// `file`, the path that was checked: the system reads `link/../x` in
			// filePath as another file.
			copyFileSync(file, dest, constants.COPYFILE_EXCL);
			break;
		} catch (e) {
			if (e?.code !== "EEXIST") break;
		}
	}
}

// Clean up backup dirs older than 7 days. Only what this hook creates: a real
// directory (lstat, so a link is neither followed nor removed) named for a
// day. That leaves everything else alone, in particular the hook copies that
// `badi update` saves and prunes itself (hooks-before-update-*).
const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;
const WEEK_MS = 7 * 86400 * 1000;
if (linkFreeDir(backupsRoot)) {
	let entries = [];
	try {
		entries = readdirSync(backupsRoot);
	} catch {
		/* no-op */
	}
	for (const entry of entries) {
		if (!DAY_DIR.test(entry)) continue;
		const p = join(backupsRoot, entry);
		try {
			const st = lstatSync(p);
			if (st.isDirectory() && Date.now() - st.mtimeMs > WEEK_MS) {
				rmSync(p, { recursive: true, force: true });
			}
		} catch {
			/* no-op */
		}
	}
}

process.exit(0);
