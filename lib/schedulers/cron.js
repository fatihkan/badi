import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { assertInstallOptions, assertJobName, shQuote } from "./validate.js";

const MARKER_PREFIX = "# badi-watcher:";

// How "crontab -l" says that the user has no table: "no crontab for <user>"
// (cronie, Vixie cron, macOS, dcron), or the missing file itself (BusyBox).
const NO_CRONTAB =
	/^(?:crontab: )?no crontab for \S|^crontab: can't open '[^'/]+': No such file or directory$/;

// Every line has to say so: next to another line it can be about something else.
function saysNoCrontab(said) {
	const lines = said
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	return lines.length > 0 && lines.every((line) => NO_CRONTAB.test(line));
}

const READ_LIMIT_MS = 10_000;
// macOS can open a permission dialog for a write, and the user has to answer it.
const WRITE_LIMIT_MS = 120_000;

// In this module the table is a string of one character per byte (latin1). It
// holds the user's own lines, in whatever encoding they are, and they are
// written back exactly as they were read. asTable/asText convert our own part.
const asTable = (text) => Buffer.from(text, "utf-8").toString("latin1");
const asText = (table) => Buffer.from(table, "latin1").toString("utf-8");

/** Run crontab. { table, said, why }, where `why` is null on success. */
function runCrontab(run, args, limitMs, input) {
	const r = run("crontab", args, {
		input,
		timeout: limitMs,
		killSignal: "SIGKILL",
		// Some cron versions translate the message matched above.
		env: { ...process.env, LC_ALL: "C" },
	});
	const table = r.stdout?.toString("latin1") ?? "";
	const said = r.stderr?.toString("utf-8").trim() ?? "";
	if (!r.error && r.status === 0) return { table, said, why: null };
	let why = said;
	const timedOut = r.error?.code === "ETIMEDOUT";
	if (timedOut) {
		why = `no answer within ${limitMs / 1000} seconds`;
	} else if (!why) {
		why =
			r.error?.message ||
			(r.signal ? `ended by ${r.signal}` : `exit ${r.status}, no message`);
	}
	// Only a program that ran to its end can say that there is no table.
	const none = !r.error && r.status !== null && !table && saysNoCrontab(said);
	return { table, said, why, none, timedOut };
}

/**
 * The user's crontab, "" when there is none. Throws for every other failure:
 * install and uninstall write back what they read here, so a failed read taken
 * for an empty table would replace all of the user's entries.
 */
function readCrontab(run) {
	const { table, why, none } = runCrontab(run, ["-l"], READ_LIMIT_MS);
	if (why === null) return table;
	if (none) return "";
	throw new Error(`crontab read failed, the crontab was not changed: ${why}`);
}

function writeCrontab(run, table) {
	const { why, timedOut } = runCrontab(
		run,
		["-"],
		WRITE_LIMIT_MS,
		Buffer.from(table, "latin1"),
	);
	if (timedOut) {
		// Whether the table was replaced before the end is not known here.
		throw new Error(
			`crontab write failed: it did not finish within ${WRITE_LIMIT_MS / 1000} seconds. A permission dialog may have been waiting for an answer. Look at "crontab -l" before you try again.`,
		);
	}
	if (why !== null) throw new Error(`crontab write failed: ${why}`);
}

function intervalToCron(intervalSeconds) {
	if (intervalSeconds >= 86400) return "0 0 * * *"; // daily
	if (intervalSeconds >= 3600) {
		const h = Math.round(intervalSeconds / 3600);
		return `0 */${h} * * *`;
	}
	const m = Math.max(1, Math.round(intervalSeconds / 60));
	return `*/${m} * * * *`;
}

function markerFor(name) {
	return `${MARKER_PREFIX}${name}`;
}

/**
 * Drop the marker line of `name` and the job line that follows it. The marker
 * is matched as a whole line: a substring match would also hit every watcher
 * whose name merely starts with this one ("api" vs "api-staging").
 *
 * The line after the marker goes only if it is the job that was written for
 * this name. In a crontab edited by hand the marker can sit above something
 * else (the job line was deleted, the user's own entry moved up), and that
 * line is not ours to remove.
 */
export function removeMarkedLines(crontab, name) {
	const marker = markerFor(assertJobName(name));
	// Every version of install wrote "... agent run <name> ..." as the job.
	// The name is letters, digits and hyphens, so it is safe inside a RegExp.
	const job = new RegExp(`\\sagent run ${name}(\\s|$)`);
	const lines = crontab.split("\n");
	const kept = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].trim() === marker) continue;
		if (i > 0 && lines[i - 1].trim() === marker && job.test(lines[i])) continue;
		kept.push(lines[i]);
	}
	return kept.join("\n");
}

function hasMarker(crontab, name) {
	const marker = markerFor(name);
	return crontab.split("\n").some((line) => line.trim() === marker);
}

/**
 * Whether there is a crontab program. Only that: a program that is there and
 * fails (no permission, any exit code, no answer) must not count as "no cron
 * here", or a job in the table that cannot be read is taken for not installed.
 */
function cronAvailable() {
	const names =
		process.platform === "win32" ? ["crontab.exe", "crontab.com"] : ["crontab"];
	// Without PATH the system looks in these two.
	const dirs = (process.env.PATH ?? "/usr/bin:/bin").split(delimiter);
	return dirs.some((dir) =>
		names.some((name) => {
			try {
				return statSync(join(dir || ".", name)).isFile();
			} catch {
				return false;
			}
		}),
	);
}

/**
 * The crontab line for a job. Every word is shell-quoted (the working
 * directory used to be interpolated bare, so a directory name could add
 * commands), and "%" is escaped because cron turns a bare one into a newline.
 *
 * Without a log directory the output is discarded. It used to go to a fixed
 * name in /tmp, a directory every user of the machine can write to: whoever
 * puts a link there first decides which file the job appends to.
 */
function buildLine({ name, cmd, args, cwd, intervalSeconds, logDir }) {
	const output = logDir
		? `>> ${shQuote(join(logDir, `badi-watcher-${name}.log`))} 2>&1`
		: ">/dev/null 2>&1";
	const command = `cd ${shQuote(cwd)} && ${[cmd, ...args].map(shQuote).join(" ")} ${output}`;
	return `${intervalToCron(intervalSeconds)} ${command.replace(/%/g, "\\%")}`;
}

export default {
	id: "cron",
	platform: "*",

	isAvailable() {
		return cronAvailable();
	},

	install(opts, { dryRun, run = spawnSync } = {}) {
		// This adds a line to the user's crontab. What goes into it is checked
		// here, not left to the caller (validate.js lists what is checked).
		const o = assertInstallOptions(opts);
		const line = buildLine(o);
		const marker = markerFor(o.name);

		if (dryRun) return { plan: { line, marker } };

		if (o.logDir) mkdirSync(o.logDir, { recursive: true });
		const kept = removeMarkedLines(readCrontab(run), o.name);
		const lead = kept === "" || kept.endsWith("\n") ? kept : `${kept}\n`;
		writeCrontab(run, `${lead}${marker}\n${asTable(line)}\n`);
		return { plan: { line, marker } };
	},

	uninstall({ name }, { dryRun, run = spawnSync } = {}) {
		const marker = markerFor(assertJobName(name));
		if (dryRun) return { plan: { marker } };
		const existing = readCrontab(run);
		const cleaned = removeMarkedLines(existing, name);
		if (cleaned === existing) return { existed: false, plan: { marker } };
		writeCrontab(run, cleaned);
		return { existed: true, plan: { marker } };
	},

	isInstalled({ name }, { run = spawnSync } = {}) {
		// before the crontab is read, not as an argument evaluated after it
		assertJobName(name);
		return hasMarker(readCrontab(run), name);
	},

	describe({ name }, { run = spawnSync } = {}) {
		const marker = markerFor(assertJobName(name));
		const lines = readCrontab(run).split("\n");
		const idx = lines.findIndex((line) => line.trim() === marker);
		if (idx === -1) return null;
		return {
			scheduler: "cron",
			entry: asText(lines.slice(idx, idx + 2).join("\n")),
		};
	},
};
