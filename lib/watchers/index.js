import {
	appendFileSync,
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isValidJobName } from "../schedulers/validate.js";
import {
	listWatcherFiles,
	loadWatcher,
	parseEvery,
	REPORT_DIR,
	resolveReportPath,
	validateWatcher,
} from "./parse.js";
import { pinnedNames, readPinned, refusalAdvice } from "./pin.js";
import { stateHome } from "./safe-fs.js";
import runFileCheck from "./types/file.js";
import runGitCheck from "./types/git.js";
import runHttpCheck from "./types/http.js";
import runLogCheck from "./types/log.js";
import runShellCheck from "./types/shell.js";

export {
	listWatcherFiles,
	loadWatcher,
	parseEvery,
	REPORT_DIR,
	resolveReportPath,
	validateWatcher,
};

// ─── State (offset / mtime / deps snapshot) ───

// The location is worked out when it is used, not when this module is
// imported: BADI_STATE_HOME has to take effect for a caller that sets it
// later (tests point it at a temporary directory).
export function statePath() {
	return join(stateHome(), "watcher-state.json");
}

export function loadState() {
	const path = statePath();
	if (!existsSync(path)) return {};
	try {
		return JSON.parse(readFileSync(path, "utf-8")) || {};
	} catch {
		return {};
	}
}
export function saveState(all) {
	const path = statePath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(all, null, 2));
}

// ─── Runner ───

const TYPE_RUNNERS = {
	git: runGitCheck,
	shell: runShellCheck,
	file: runFileCheck,
	log: runLogCheck,
	http: runHttpCheck,
};

/**
 * Run one watcher end-to-end: load state → run all checks → write report →
 * save state. Returns { watcher, results, overall }.
 *
 * With `content`, that text is the watcher and the file is not read again:
 * a scheduled run passes the text it has just compared with the pin, so what
 * was checked is what runs.
 */
export async function runWatcher(
	filePath,
	{ cwd = process.cwd(), content } = {},
) {
	const watcher = loadWatcher(filePath, { content });
	if (!watcher.active) {
		return {
			watcher,
			results: [],
			overall: "skipped",
			message: "active: false",
		};
	}

	const allState = loadState();
	const myState = allState[watcher.name] || {};

	const results = [];
	for (const check of watcher.watches) {
		const runner = TYPE_RUNNERS[check.type];
		if (!runner) {
			results.push({
				check,
				pass: false,
				message: `Unknown type: ${check.type}`,
			});
			continue;
		}
		try {
			const r = await runner(check, { cwd, state: myState });
			results.push({ check, ...r });
		} catch (e) {
			results.push({ check, pass: false, message: `Error: ${e.message}` });
		}
	}

	allState[watcher.name] = myState;
	saveState(allState);

	const overall = results.every((r) => r.pass) ? "ok" : "alert";
	writeReport(watcher, results, overall, cwd);

	return { watcher, results, overall };
}

// ─── Report writer ───

function ts() {
	const d = new Date();
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// True when the file is empty or its last byte is a newline. False when that
// cannot be found out: a blank line too many does no harm.
function endsWithNewline(path) {
	let fd;
	try {
		fd = openSync(path, "r");
		const { size } = fstatSync(fd);
		if (size === 0) return true;
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		return last[0] === 0x0a;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

export function writeReport(watcher, results, overall, cwd) {
	// Throws when report_to would land outside the reports directory.
	const path = resolveReportPath(cwd, watcher.reportTo);
	if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true });
	const lines = [];
	lines.push(`## ${ts()} — ${overall.toUpperCase()}`);
	for (const r of results) {
		const tag = r.pass ? "OK" : "FAIL";
		lines.push(
			`- [${tag}] ${r.check.type}: ${r.message}${r.check.scope ? ` (${r.check.scope})` : ""}`,
		);
		if (r.details?.length) {
			for (const d of r.details) lines.push(`    - ${d}`);
		}
	}
	lines.push("");

	if (!existsSync(path)) {
		const header = [
			`# Watcher Report: ${watcher.name}`,
			watcher.description ? `> ${watcher.description}` : null,
			"",
			"",
		]
			.filter((x) => x !== null)
			.join("\n");
		writeFileSync(path, header);
	}
	// An entry is found again by its "## " heading at the start of a line. A
	// report that does not end in a newline (edited by hand, cut short) would
	// take the heading into its last line, and the entry would not be read.
	const lead = endsWithNewline(path) ? "" : "\n";
	appendFileSync(path, `${lead}${lines.join("\n")}\n`);
}

// ─── Summary for /start + badi agent status ───

/**
 * Parse a watcher report file and return entries newer than `sinceMs` ago.
 * Returns [{timestamp, overall, lines: string[]}].
 */
export function readRecentEntries(reportPath, sinceMs) {
	if (!existsSync(reportPath)) return [];
	const content = readFileSync(reportPath, "utf-8");
	const cutoff = Date.now() - sinceMs;
	const entries = [];
	const blocks = content.split(/^## /m).slice(1);
	for (const b of blocks) {
		const m = b.match(
			/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) — (\w+)\n([\s\S]*?)(?=\n*$)/,
		);
		if (!m) continue;
		const [_, timestamp, overall, body] = m;
		const [datePart, timePart] = timestamp.split(" ");
		const [y, mo, d] = datePart.split("-").map(Number);
		const [h, mi] = timePart.split(":").map(Number);
		const when = new Date(y, mo - 1, d, h, mi).getTime();
		if (when < cutoff) continue;
		entries.push({
			timestamp,
			overall: overall.toLowerCase(),
			lines: body.trim().split("\n"),
		});
	}
	return entries;
}

function summaryOf(name, reportPath, sinceMs) {
	const entries = readRecentEntries(reportPath, sinceMs);
	const alerts = entries.filter((e) => e.overall === "alert");
	return {
		name,
		reportPath,
		total: entries.length,
		alerts: alerts.length,
		latest: entries[entries.length - 1] || null,
		alertEntries: alerts,
	};
}

// A watcher whose file no longer loads, or is gone while it is still
// installed, has no report_to to read. A refused scheduled run writes its
// alert to the default report of that name in this case, so that is where to
// look. Nothing recent there means there is nothing to say about it.
function fallbackSummary(projectRoot, name, sinceMs) {
	if (!isValidJobName(name)) return null;
	try {
		const reportPath = resolveReportPath(
			projectRoot,
			`${REPORT_DIR}/${name}.md`,
		);
		const summary = summaryOf(name, reportPath, sinceMs);
		return summary.total > 0 ? summary : null;
	} catch {
		return null;
	}
}

// The alert line a refused scheduled run writes into a report.
const PIN_ALERT_LINE = /^- \[FAIL\] pin: /;

function hasPinAlert(summary) {
	return summary.alertEntries.some((e) =>
		e.lines.some((line) => PIN_ALERT_LINE.test(line)),
	);
}

/**
 * Collect recent-warning summary across all watchers under projectRoot.
 *
 * Whether an installed watcher has stopped running is taken from its pin,
 * which lives outside the project, and not from a report file inside it: the
 * alert of a refused run is written once per changed version, and it can be
 * missing (nothing could be written, it went to another report than the one
 * the changed file names, it is older than the window). A watcher whose file
 * is not the installed one gets an alert here in any case.
 */
export function summarizeRecent(projectRoot, sinceMs = 24 * 3600 * 1000) {
	const files = listWatcherFiles(projectRoot);
	// By file name: the name a job is registered and pinned under. The value
	// is null when there is nothing to say about that watcher.
	const byFile = new Map();
	for (const f of files) {
		const fileName = basename(f, ".md");
		let summary;
		try {
			const w = loadWatcher(f);
			const reportPath = resolveReportPath(projectRoot, w.reportTo);
			summary = summaryOf(w.name, reportPath, sinceMs);
		} catch {
			summary = fallbackSummary(projectRoot, fileName, sinceMs);
		}
		byFile.set(fileName, summary);
	}
	for (const name of pinnedNames(projectRoot)) {
		// Installed here, but the file is gone.
		if (!byFile.has(name)) {
			byFile.set(name, fallbackSummary(projectRoot, name, sinceMs));
		}
		const pinned = readPinned(projectRoot, name);
		if (pinned.state !== "changed") continue;
		let summary = byFile.get(name);
		if (!summary) {
			summary = {
				name,
				reportPath: null,
				total: 0,
				alerts: 0,
				latest: null,
				alertEntries: [],
			};
			byFile.set(name, summary);
		}
		// The refused run's own alert is in the window: that one is shown.
		if (hasPinAlert(summary)) continue;
		const { why, next } = refusalAdvice(name, pinned);
		const entry = {
			timestamp: ts(),
			overall: "alert",
			lines: [`- [FAIL] pin: Not running: ${why}. ${next}`],
		};
		summary.alertEntries.push(entry);
		summary.alerts++;
		summary.total++;
		summary.latest = entry;
	}
	return [...byFile.values()].filter(Boolean);
}
