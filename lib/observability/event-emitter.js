// Badi typed event emission — self-telemetry.
//
// Privacy note:
//   - All records are LOCAL: ~/.claude/projects/<project>/badi-events.jsonl
//   - No data is sent to any external system (no network call).
//   - fully disabled with BADI_TELEMETRY=off (every call a no-op).
//   - Tokens, secrets, and user content are NOT STORED in args/payload.
//     Only the cmd name + duration_ms + exit_code + known safe fields. Of an
//     error only its code or class name is kept (errorLabel), never its
//     message: a message can quote a path, an argument or file content.
//
// Format: JSONL, one event per line.
//   { ts, type, cmd?, duration_ms?, exit_code?, ... }

import { appendFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const TELEMETRY_OFF =
	process.env.BADI_TELEMETRY === "off" ||
	process.env.BADI_TELEMETRY === "0" ||
	process.env.BADI_TELEMETRY === "false";

// Allowed event types (whitelist; unknown types blocked).
//
// v1.30 review C5 fix: in addition to ALLOWED_TYPES, the `plugin.*` prefix is
// also accepted (so plugins can emit their own events).
// Plugin events must be in the "plugin.<plugin-name>.<event-name>" format,
// i.e. at least 3 parts: plugin.x.y. This structure prevents collisions with
// Badi's own events like 'plugin.skill.installed' (because Badi events are
// `badi.` prefixed).
export const ALLOWED_TYPES = new Set([
	"badi.command.started",
	"badi.command.completed",
	"badi.command.failed",
	"badi.skill.installed",
	"badi.skill.removed",
	"badi.plugin.installed",
	"badi.plugin.removed",
	"badi.publish.started",
	"badi.publish.completed",
	"badi.publish.failed",
	"badi.release.check",
	"badi.hook.fired",
]);

// Plugin event prefix check (v1.30 review C5).
// accepts the "plugin.<owner>.<event>" format, min 3 parts + each part
// kebab-case [a-z0-9-]. This pattern leaves room for plugins while
// rejecting arbitrary strings.
const PLUGIN_EVENT_RE = /^plugin\.[a-z0-9-]+\.[a-z0-9.-]+$/;

export function isAllowedType(type) {
	if (typeof type !== "string") return false;
	if (ALLOWED_TYPES.has(type)) return true;
	if (PLUGIN_EVENT_RE.test(type)) return true;
	return false;
}

function projectSlug(cwd) {
	// ~/.claude/projects/<slug>/ — compatible with Claude Code's slug
	// normalization: all path separators become "-", a leading "-" is added.
	// Example: /home/user/project -> -home-user-project
	let s = cwd.replace(/[\\/]/g, "-");
	if (!s.startsWith("-")) s = `-${s}`;
	return s;
}

function eventsLogPath(cwd) {
	const slug = projectSlug(cwd || process.cwd());
	const dir = join(homedir(), ".claude", "projects", slug);
	if (!existsSync(dir)) {
		try {
			mkdirSync(dir, { recursive: true });
		} catch {
			return null;
		}
	}
	return join(dir, "badi-events.jsonl");
}

/**
 * Emit a single event. Pure best-effort; never throws to caller.
 *   type: must be in ALLOWED_TYPES
 *   data: shallow object; only safe primitives recommended
 */
export function emit(type, data = {}) {
	if (TELEMETRY_OFF) return;
	// v1.30 review C5: accept badi.* (closed list) + plugin.* (regex).
	if (!isAllowedType(type)) return; // unknown types silently dropped
	try {
		const event = {
			ts: new Date().toISOString(),
			type,
			...sanitize(data),
		};
		const path = eventsLogPath(data.cwd || process.cwd());
		if (!path) return;
		appendFileSync(path, `${JSON.stringify(event)}\n`, "utf-8");
	} catch {
		// best-effort: never propagate telemetry errors
	}
}

/** The code ("ENOENT") or class name ("TypeError") of an error, or "Error". */
export function errorLabel(e) {
	for (const label of [e?.code, e?.name]) {
		if (typeof label === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(label))
			return label;
	}
	return "Error";
}

function sanitize(data) {
	const out = {};
	for (const [k, v] of Object.entries(data)) {
		if (k === "cwd") continue; // cwd already used for path, not stored
		if (k === "error_message") continue; // free text, see the note at the top
		if (typeof v === "string") {
			// Truncate strings to 200 chars to prevent accidental leakage
			out[k] = v.length > 200 ? `${v.slice(0, 200)}...` : v;
		} else if (typeof v === "number" || typeof v === "boolean" || v === null) {
			out[k] = v;
		} else if (Array.isArray(v)) {
			out[k] = v
				.slice(0, 50)
				.map((x) =>
					typeof x === "string" && x.length > 100 ? `${x.slice(0, 100)}...` : x,
				);
		}
		// drop nested objects / undefined silently
	}
	return out;
}

/**
 * Read all events from current project's JSONL. Best-effort.
 * Returns array of parsed events, newest first.
 *
 * For large logs, assuming an average of 200 bytes/event, a {limit} = N request
 * only needs to read the last ~N*400 bytes (tail reader, B4 fix). To read the
 * whole file, use limit=null.
 */
export async function readEvents(opts = {}) {
	const path = eventsLogPath(opts.cwd || process.cwd());
	if (!path || !existsSync(path)) return [];
	const { readFileSync } = await import("node:fs");
	const lines = readFileSync(path, "utf-8").split("\n").filter(Boolean);
	const events = [];
	for (const line of lines) {
		try {
			events.push(JSON.parse(line));
		} catch {
			// skip corrupted line
		}
	}
	return events.reverse();
}

/**
 * Tail reader (B4 fix): read the last K bytes of the file, parse after the last `\n`
 * For large JSONL files, O(K) reading instead of O(N) for `list --limit N`
 * K defaults to limit*400 bytes (200 bytes/event average).
 *
 * limit: how many events to return
 * cwd: optional project root override
 *
 * Returns array of parsed events, newest first. At most `limit` items.
 */
export async function readEventsTail(limit = 30, opts = {}) {
	const path = eventsLogPath(opts.cwd || process.cwd());
	if (!path || !existsSync(path)) return [];
	const {
		openSync,
		readSync,
		closeSync,
		statSync: stat,
	} = await import("node:fs");

	let fd;
	try {
		fd = openSync(path, "r");
	} catch {
		return [];
	}

	try {
		const { size } = stat(path);
		if (size === 0) return [];

		// Target: a tail large enough (limit * 400 bytes + safety margin).
		// Bound: the entire file.
		const target = Math.min(size, Math.max(4096, limit * 400));
		const start = size - target;
		const buf = Buffer.alloc(target);
		readSync(fd, buf, 0, target, start);

		let text = buf.toString("utf-8");
		// If we started from the middle of the file, the first line may be partial; drop it.
		if (start > 0) {
			const firstNl = text.indexOf("\n");
			if (firstNl >= 0) text = text.slice(firstNl + 1);
		}
		const lines = text.split("\n").filter(Boolean);
		const events = [];
		// Newest first: since the file is append-only, the last ones are newest.
		for (let i = lines.length - 1; i >= 0 && events.length < limit; i--) {
			try {
				events.push(JSON.parse(lines[i]));
			} catch {
				// corrupted line skip
			}
		}
		return events;
	} finally {
		try {
			closeSync(fd);
		} catch {}
	}
}

export function isEnabled() {
	return !TELEMETRY_OFF;
}

export function getEventsPath(cwd) {
	return eventsLogPath(cwd || process.cwd());
}

/**
 * Helper: time a sync/async function with command emission.
 * Returns the wrapped function's return value (or re-throws).
 */
export async function timeCommand(cmd, args, fn) {
	const start = Date.now();
	emit("badi.command.started", { cmd, args_count: args?.length || 0 });
	try {
		const result = await fn();
		emit("badi.command.completed", {
			cmd,
			duration_ms: Date.now() - start,
			exit_code: 0,
		});
		return result;
	} catch (e) {
		emit("badi.command.failed", {
			cmd,
			duration_ms: Date.now() - start,
			error: errorLabel(e),
			exit_code: 1,
		});
		throw e;
	}
}

// File size diagnostics (used by `badi events` to advise rotation).
export function eventsFileSize(cwd) {
	const p = eventsLogPath(cwd || process.cwd());
	if (!p || !existsSync(p)) return 0;
	try {
		return statSync(p).size;
	} catch {
		return 0;
	}
}

export const FILENAME = "badi-events.jsonl";
export { basename };
