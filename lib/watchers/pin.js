import { createHash } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// A watcher registered with the OS scheduler runs unattended, and the
// scheduled command re-reads the watcher file on every run. That file lives in
// the repository, so a later pull or merge can change what runs — including
// adding a shell command — without anyone having agreed to it.
//
// Installing a watcher therefore pins the exact content that was installed. A
// scheduled run refuses a file that no longer matches the pin until
// `badi agent install <name>` is run again, which is the moment the change is
// looked at and (for shell checks) confirmed.
//
// The pins live outside the repository, next to the watcher run state.

function pinsFile() {
	const home =
		process.env.BADI_STATE_HOME || join(homedir(), ".config", "badi");
	return join(home, "watcher-pins.json");
}

function readPins() {
	try {
		const data = JSON.parse(readFileSync(pinsFile(), "utf-8"));
		return data && typeof data === "object" && !Array.isArray(data) ? data : {};
	} catch {
		return {};
	}
}

function writePins(data) {
	const file = pinsFile();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

/** Identity of a watcher file: its real path. null unless a regular file. */
function keyOf(file) {
	try {
		if (!lstatSync(file).isFile()) return null;
		return realpathSync(file);
	} catch {
		return null;
	}
}

/** Same identity for a file that may already be gone (uninstall / remove). */
function looseKeyOf(file) {
	const key = keyOf(file);
	if (key) return key;
	try {
		return join(realpathSync(dirname(file)), basename(file));
	} catch {
		return resolve(file);
	}
}

function digest(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Pin the watcher file as it is right now. False if it is not a regular file. */
export function pinWatcher(file) {
	const key = keyOf(file);
	if (!key) return false;
	const pins = readPins();
	pins[key] = { sha256: digest(key), pinnedAt: new Date().toISOString() };
	writePins(pins);
	return true;
}

/** Drop the pin (uninstall / remove). */
export function unpinWatcher(file) {
	const pins = readPins();
	const key = looseKeyOf(file);
	if (!(key in pins)) return false;
	delete pins[key];
	writePins(pins);
	return true;
}

/**
 * "valid"    the file is exactly what was installed
 * "changed"  it was pinned, and its content is different now
 * "unpinned" no pin for it (never installed with pinning, or not a regular file)
 */
export function pinState(file) {
	const key = keyOf(file);
	if (!key) return "unpinned";
	const pin = readPins()[key];
	if (!pin || typeof pin.sha256 !== "string") return "unpinned";
	try {
		return pin.sha256 === digest(key) ? "valid" : "changed";
	} catch {
		return "unpinned";
	}
}
