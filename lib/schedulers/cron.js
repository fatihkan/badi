import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertInstallOptions, assertJobName, shQuote } from "./validate.js";

const MARKER_PREFIX = "# badi-watcher:";

function readCrontab() {
	const r = spawnSync("crontab", ["-l"], { encoding: "utf-8" });
	if (r.status !== 0) return "";
	return r.stdout || "";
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
 */
export function removeMarkedLines(crontab, name) {
	const marker = markerFor(name);
	const lines = crontab.split("\n");
	const kept = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].trim() === marker) continue;
		// The line right after a marker is the job itself.
		if (i > 0 && lines[i - 1].trim() === marker) continue;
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
 */
function buildLine({ name, cmd, args, cwd, intervalSeconds, logDir }) {
	const log = join(logDir || "/tmp", `badi-watcher-${name}.log`);
	const command = `cd ${shQuote(cwd)} && ${[cmd, ...args].map(shQuote).join(" ")} >> ${shQuote(log)} 2>&1`;
	return `${intervalToCron(intervalSeconds)} ${command.replace(/%/g, "\\%")}`;
}

export default {
	id: "cron",
	platform: "*",

	isAvailable() {
		return cronAvailable();
	},

	install(opts, { dryRun } = {}) {
		// This adds a line to the user's crontab. Every value that goes into it
		// is validated here, whoever the caller is.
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
		return hasMarker(readCrontab(), assertJobName(name));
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
