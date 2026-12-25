import { isAbsolute } from "node:path";

// Every scheduler adapter writes a job into the user's own scheduler (crontab,
// LaunchAgents, systemd user units, Task Scheduler): something that keeps
// running unattended. Each adapter runs the checks below on what it is given:
//
// - the watcher name: letters, digits and hyphens, at most 64 characters
// - the command and every argument: non-empty strings without ASCII control
//   characters
// - the working directory and the log directory: the same, and an absolute
//   path; the working directory may not end in whitespace or a backslash
// - the interval: whole seconds, from one minute to 31 days
//
// That is the whole list. Quoting for the target format is each adapter's own
// job, and nothing here judges what the command does: it does not have to be
// an absolute path, for one. A caller that passes values it did not choose
// itself still has to check them.

// Letters, digits and hyphens. The name becomes a file name (plist, unit) and
// a marker inside the crontab, so no separators, dots or whitespace.
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;
// ASCII control characters, newline included: one of these in a value that is
// written into a crontab line or a unit file starts a new line of the
// attacker's choosing.
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const CONTROL = /[\x00-\x1f\x7f]/;
const MIN_INTERVAL = 60;
const MAX_INTERVAL = 31 * 24 * 3600;
/** `code` of the error assertInstallOptions throws for a bad interval. */
export const INVALID_INTERVAL = "BADI_INVALID_INTERVAL";

export function isValidJobName(name) {
	return typeof name === "string" && NAME_RE.test(name);
}

export function assertJobName(name) {
	if (!isValidJobName(name)) {
		throw new Error(
			`Invalid watcher name: ${JSON.stringify(name)} (letters, digits and hyphens, up to 64 characters)`,
		);
	}
	return name;
}

function assertPlain(value, label) {
	if (typeof value !== "string" || !value || CONTROL.test(value)) {
		throw new Error(
			`Invalid ${label}: expected a non-empty string without control characters`,
		);
	}
}

function assertDir(value, label) {
	assertPlain(value, label);
	if (!isAbsolute(value)) {
		throw new Error(`Invalid ${label}: expected an absolute path`);
	}
}

/** Validate the options object every adapter's install() receives. */
export function assertInstallOptions(opts) {
	const o = opts || {};
	assertJobName(o.name);
	assertPlain(o.cmd, "command");
	if (!Array.isArray(o.args))
		throw new Error("Invalid args: expected an array");
	o.args.forEach((arg, i) => {
		assertPlain(arg, `argument ${i + 1}`);
	});
	assertDir(o.cwd, "working directory");
	// A systemd unit continues a line that ends in a backslash onto the next
	// one and drops whitespace at the end of a value, so such a directory would
	// not come back as the same directory. Refused in every adapter, so that a
	// watcher installs the same way on every scheduler.
	if (/[\s\\]$/.test(o.cwd)) {
		throw new Error(
			"Invalid working directory: it cannot end in whitespace or a backslash",
		);
	}
	if (o.logDir !== undefined) assertDir(o.logDir, "log directory");
	if (
		!Number.isInteger(o.intervalSeconds) ||
		o.intervalSeconds < MIN_INTERVAL ||
		o.intervalSeconds > MAX_INTERVAL
	) {
		// The code lets a caller tell this apart from the other rejections: the
		// interval is the one value that comes from the watcher file.
		throw Object.assign(
			new Error(
				`Invalid interval: expected whole seconds between ${MIN_INTERVAL} and ${MAX_INTERVAL}`,
			),
			{ code: INVALID_INTERVAL },
		);
	}
	return o;
}

/**
 * Quote one word for a POSIX shell. Plain words are left bare so the job stays
 * readable; anything else is single-quoted, which leaves nothing for the shell
 * to interpret. "=" is not plain: a bare NAME=value where a command is
 * expected is an assignment, not a command.
 */
export function shQuote(word) {
	if (/^[A-Za-z0-9_@+:,./-]+$/.test(word)) return word;
	return `'${word.replace(/'/g, "'\\''")}'`;
}
