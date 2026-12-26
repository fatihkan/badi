import { createHash } from "node:crypto";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { readProjectBytes } from "../project-fs.js";
import { isValidJobName } from "../schedulers/validate.js";
import { realDir, stateHome, writeFileAtomic } from "./safe-fs.js";

// A watcher registered with the OS scheduler runs unattended, and its
// definition is a file in the repository: a later pull or merge can change it.
// Installing a watcher therefore records the sha256 of the watcher file as it
// was installed, and a scheduled run executes exactly that content or nothing.
// Running `badi agent install <name>` again records the file as it is then.
//
// The pin covers the watcher file and nothing else. A shell check runs its
// command against the repository as it is at each run; the scripts that
// command calls are not pinned.
//
// Two rules keep the check and the use about the same thing:
// - The file is read once. The bytes that are hashed are the bytes that get
//   parsed and run; no second read through a path that may lead elsewhere.
// - A pin belongs to the project the job runs in plus the watcher name, not
//   to wherever links below the project lead. A pin made in one project does
//   not count in another.
//
// Pins live outside the repository, one small file each, so nothing has to
// read, change and rewrite a file that other pins share.

const SHA256_RE = /^[0-9a-f]{64}$/;

function sha256(data) {
	return createHash("sha256").update(data).digest("hex");
}

function recordBase(cwd, name) {
	const root = realDir(cwd);
	const key = join(root, ".claude", "watchers", `${name}.md`);
	return {
		root,
		key,
		base: join(stateHome(), "watcher-pins", sha256(key)),
	};
}

function readJson(file) {
	try {
		const data = JSON.parse(readFileSync(file, "utf-8"));
		return data && typeof data === "object" && !Array.isArray(data)
			? data
			: null;
	} catch {
		return null;
	}
}

function remove(file) {
	try {
		unlinkSync(file);
		return true;
	} catch {
		return false;
	}
}

/**
 * The sha256 the pin of this watcher records, or null when there is no pin.
 * For a caller that has the file's bytes in hand already and must compare
 * those, not a second read of the file.
 */
export function pinnedSha256(cwd, name) {
	if (!isValidJobName(name)) return null;
	const { key, base } = recordBase(cwd, name);
	const record = readJson(`${base}.json`);
	return record?.key === key && SHA256_RE.test(record.sha256)
		? record.sha256
		: null;
}

/**
 * The watcher file of `name` in the project at `cwd`, read once.
 *
 *   { status: "ok", bytes, content, sha256 }
 *   { status: "missing" }    nothing at that path
 *   { status: "unusable", link }
 *                            something is there, but not a readable regular
 *                            file. `link` is the message to show when the file
 *                            or a directory above it is a symbolic link; badi
 *                            does not look behind it.
 *
 * The hash is over the raw bytes; `content` is the utf-8 text of those bytes.
 */
export function readWatcherFile(cwd, name) {
	if (!isValidJobName(name)) return { status: "unusable" };
	try {
		const bytes = readProjectBytes(cwd, `.claude/watchers/${name}.md`);
		if (!bytes) return { status: "missing" };
		return {
			status: "ok",
			bytes,
			content: bytes.toString("utf-8"),
			sha256: sha256(bytes),
		};
	} catch (e) {
		// a file where a directory should be: there is no watcher below it
		if (e?.code === "NOT_A_DIRECTORY") return { status: "missing" };
		return e?.code === "LINK"
			? { status: "unusable", link: e.message }
			: { status: "unusable" };
	}
}

/**
 * Pin the watcher `name` of the project at `cwd`. Returns false when there is
 * no regular file to pin.
 *
 * `source` is a result of readWatcherFile: pass it to pin the bytes that were
 * already read (and shown, and confirmed) instead of whatever is on disk by
 * the time this runs.
 */
export function pinWatcher(cwd, name, source) {
	if (!isValidJobName(name)) return false;
	const src = source ?? readWatcherFile(cwd, name);
	if (src?.status !== "ok") return false;
	const { root, key, base } = recordBase(cwd, name);
	const record = {
		key,
		root,
		name,
		sha256: sha256(src.bytes),
		pinnedAt: new Date().toISOString(),
	};
	writeFileAtomic(`${base}.json`, `${JSON.stringify(record, null, 2)}\n`);
	// A new approval starts a new history of refusals.
	remove(`${base}.refused.json`);
	return true;
}

/** Drop the pin (uninstall / remove). True when there was one. */
export function unpinWatcher(cwd, name) {
	if (!isValidJobName(name)) return false;
	const { base } = recordBase(cwd, name);
	remove(`${base}.refused.json`);
	return remove(`${base}.json`);
}

/**
 * Read the watcher file once and compare it with its pin.
 *
 *   { state: "valid", content, sha256 }   exactly what was installed; `content`
 *                                         is the text to run
 *   { state: "changed", sha256, missing } pinned, but the file is different
 *                                         now, gone, or no regular file
 *   { state: "unpinned", sha256, missing } no pin for it
 *
 * Only "valid" carries content: nothing else is meant to be executed.
 * `sha256` identifies what was looked at (a status word when there were no
 * bytes to hash), so a caller can tell one refused version from the next.
 * `link` is that of readWatcherFile.
 */
export function readPinned(cwd, name) {
	if (!isValidJobName(name)) {
		return { state: "unpinned", sha256: "unusable", missing: false };
	}
	const pinned = pinnedSha256(cwd, name);
	const src = readWatcherFile(cwd, name);
	if (src.status !== "ok") {
		return {
			state: pinned ? "changed" : "unpinned",
			sha256: src.status,
			missing: src.status === "missing",
			...(src.link && { link: src.link }),
		};
	}
	if (pinned === src.sha256) {
		return { state: "valid", content: src.content, sha256: src.sha256 };
	}
	return {
		state: pinned ? "changed" : "unpinned",
		sha256: src.sha256,
		missing: false,
	};
}

/**
 * Why a watcher that readPinned did not find "valid" is not run on schedule,
 * and what to do about it: { why, next }. The refused run and
 * `badi agent status` say it in the same words.
 */
export function refusalAdvice(name, pinned) {
	// Installing refuses a link too, so approving it as it is would not help.
	const approve = pinned.link
		? `Put the real file or directory in its place, then run \`badi agent install ${name}\`.`
		: `Review the watcher file, then run \`badi agent install ${name}\` to approve it.`;
	const link = pinned.link ? ` (${pinned.link})` : "";
	if (pinned.state === "unpinned") {
		return {
			why: `no installed version of it is recorded${link}`,
			next: approve,
		};
	}
	if (pinned.missing) {
		return {
			why: "its file is gone, but it is still installed",
			next: `Restore the watcher file, or run \`badi agent uninstall ${name}\`.`,
		};
	}
	return { why: `it changed after it was installed${link}`, next: approve };
}

/** "valid" | "changed" | "unpinned", for display. */
export function pinState(cwd, name) {
	return readPinned(cwd, name).state;
}

/** Names pinned for the project at `cwd`, whether or not their file exists. */
export function pinnedNames(cwd) {
	const dir = join(stateHome(), "watcher-pins");
	let files;
	try {
		files = readdirSync(dir);
	} catch {
		return [];
	}
	const root = realDir(cwd);
	const names = new Set();
	for (const f of files) {
		if (!f.endsWith(".json") || f.endsWith(".refused.json")) continue;
		const record = readJson(join(dir, f));
		if (
			record?.root === root &&
			isValidJobName(record.name) &&
			record.key === join(root, ".claude", "watchers", `${record.name}.md`)
		) {
			names.add(record.name);
		}
	}
	return [...names].sort();
}

// ─── Installing: put the previous pin back when registration fails ───

/** The stored pin as it is now (null when there is none), for restorePin. */
export function pinSnapshot(cwd, name) {
	if (!isValidJobName(name)) return null;
	try {
		return readFileSync(`${recordBase(cwd, name).base}.json`, "utf-8");
	} catch {
		return null;
	}
}

/** Put back what pinSnapshot returned. */
export function restorePin(cwd, name, snapshot) {
	if (!isValidJobName(name)) return;
	const { base } = recordBase(cwd, name);
	if (snapshot === null) remove(`${base}.json`);
	else writeFileAtomic(`${base}.json`, snapshot);
}

// ─── Refused scheduled runs: remember what was refused last ───
//
// A refused run is reported on every run (exit code, scheduler log), but its
// alert goes into the watcher report once per refused version. The memory of
// that lives here, next to the pin, outside the project.

/** What rememberRefusal stored last for this watcher, or null. */
export function lastRefusal(cwd, name) {
	if (!isValidJobName(name)) return null;
	const record = readJson(`${recordBase(cwd, name).base}.refused.json`);
	return typeof record?.what === "string" ? record.what : null;
}

export function rememberRefusal(cwd, name, what) {
	if (!isValidJobName(name)) return;
	const record = { what, at: new Date().toISOString() };
	try {
		writeFileAtomic(
			`${recordBase(cwd, name).base}.refused.json`,
			`${JSON.stringify(record)}\n`,
		);
	} catch {
		// Not remembered: the next refused run writes its alert again.
	}
}

/** A run went through: the next refusal is news again, whatever its content. */
export function forgetRefusal(cwd, name) {
	if (!isValidJobName(name)) return;
	remove(`${recordBase(cwd, name).base}.refused.json`);
}
