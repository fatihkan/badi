import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertInstallOptions, assertJobName, shQuote } from "./validate.js";

const MARKER_PREFIX = "# badi-watcher:";

// How "crontab -l" says that the user has no table: "no crontab for <user>"
// (cronie, Vixie cron, macOS, dcron), or the missing file itself (BusyBox).
const NO_CRONTAB =
	/^(?:crontab: )?no crontab for \S|^crontab: can't open '[^'/]+': No such file or directory$/m;

/**
 * The user's crontab, "" when there is none. Throws for every other failure:
 * install and uninstall write back what they read here, so a failed read taken
 * for an empty table would replace all of the user's entries.
 */
function readCrontab() {
	const r = spawnSync("crontab", ["-l"], {
		encoding: "utf-8",
		// Some cron versions translate the message matched above.
		env: { ...process.env, LC_ALL: "C" },
	});
	if (r.status === 0) return r.stdout;
	const said = r.stderr?.trim() || "";
	if (r.status !== null && !r.stdout && NO_CRONTAB.test(said)) return "";
	const why =
		said ||
		r.error?.message ||
		(r.signal ? `ended by ${r.signal}` : `exit ${r.status}, no message`);
	throw new Error(`crontab read failed, nothing was changed: ${why}`);
}

function writeCrontab(content) {
	const r = spawnSync("crontab", ["-"], {
		input: content,
		encoding: "utf-8",
	});
	if (r.status !== 0) {
		throw new Error(`crontab write failed: ${r.stderr?.trim()}`);
	}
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

function cronAvailable() {
	const r = spawnSync("crontab", ["-l"], { stdio: "ignore" });
	return r.status === 0 || r.status === 1; // 1 = empty but command present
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

	install(opts, { dryRun } = {}) {
		// This adds a line to the user's crontab. What goes into it is checked
		// here, not left to the caller (validate.js lists what is checked).
		const o = assertInstallOptions(opts);
		const line = buildLine(o);
		const marker = markerFor(o.name);

		if (dryRun) return { plan: { line, marker } };

		if (o.logDir) mkdirSync(o.logDir, { recursive: true });
		const existing = readCrontab();
		const cleaned = removeMarkedLines(existing, o.name);
		const updated = `${cleaned.trimEnd()}\n${marker}\n${line}\n`;
		writeCrontab(updated);
		return { plan: { line, marker } };
	},

	uninstall({ name }, { dryRun } = {}) {
		const marker = markerFor(assertJobName(name));
		if (dryRun) return { plan: { marker } };
		const existing = readCrontab();
		const cleaned = removeMarkedLines(existing, name);
		if (cleaned === existing) return { existed: false, plan: { marker } };
		writeCrontab(cleaned);
		return { existed: true, plan: { marker } };
	},

	isInstalled({ name }) {
		// before the crontab is read, not as an argument evaluated after it
		assertJobName(name);
		return hasMarker(readCrontab(), name);
	},

	describe({ name }) {
		const marker = markerFor(assertJobName(name));
		const lines = readCrontab().split("\n");
		const idx = lines.findIndex((line) => line.trim() === marker);
		if (idx === -1) return null;
		return {
			scheduler: "cron",
			entry: lines.slice(idx, idx + 2).join("\n"),
		};
	},
};
