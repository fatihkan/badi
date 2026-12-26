import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendProjectFile, printable } from "../project-fs.js";
import { isValidJobName } from "../schedulers/validate.js";
import {
	listWatcherFiles,
	loadWatcher,
	locateReport,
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
 *
 * Throws before any check runs when the report cannot be reached (a link in
 * the way). When it is only the writing that fails, the error carries the
 * outcome as `run`, so a caller can still show it.
 */
export async function runWatcher(
	filePath,
	{ cwd = process.cwd(), content } = {},
) {
	const watcher = loadWatcher(filePath, { content, root: cwd });
	if (!watcher.active) {
		return {
			watcher,
			results: [],
			overall: "skipped",
			message: "active: false",
		};
	}

	locateReport(cwd, watcher.reportTo);

	const allState = loadState();
	// Names and paths come from the watcher file. "constructor" is a valid
	// watcher name and "__proto__" a possible path: neither may reach what an
	// ordinary object inherits, so only own keys are read, into an object that
	// inherits nothing.
	const myState = Object.assign(
		Object.create(null),
		Object.hasOwn(allState, watcher.name) ? allState[watcher.name] : null,
	);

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
	const run = { watcher, results, overall };
	try {
		writeReport(watcher, results, overall, cwd);
	} catch (e) {
		throw Object.assign(e, { run });
	}
	return run;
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
	// Throws when report_to would land outside the reports directory, or when a
	// link is in the way.
	const { path, rel, exists } = locateReport(cwd, watcher.reportTo);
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

	let lead;
	if (exists) {
		// An entry is found again by its "## " heading at the start of a line. A
		// report that does not end in a newline (edited by hand, cut short) would
		// take the heading into its last line, and the entry would not be read.
		lead = endsWithNewline(path) ? "" : "\n";
	} else {
		lead = [
			`# Watcher Report: ${watcher.name}`,
			watcher.description ? `> ${watcher.description}` : null,
			"",
			"",
		]
			.filter((x) => x !== null)
			.join("\n");
	}
	appendProjectFile(cwd, rel, `${lead}${lines.join("\n")}\n`);
}

// ─── Report reader ───

// Reports are in the project, so a repository can ship one of any size. Only
// the end is read: new entries are appended there. This is far more than the
// entries of the usual window (one day) take.
export const MAX_REPORT_BYTES = 1024 * 1024;

/**
 * The end of a report: at most `maxBytes`, whole lines only. "" when there is
 * no regular file to read.
 */
export function readReportTail(path, maxBytes = MAX_REPORT_BYTES) {
	return readTail(path, maxBytes).text;
}

// `problem` completes a sentence that starts with the name of the report. It
// is null for a report that was read, and for one that does not exist (yet).
function readTail(path, maxBytes) {
	const failed = (problem) => ({ text: "", problem });
	const read = (text) => ({ text, problem: null });
	let fd;
	try {
		// O_NONBLOCK (absent on Windows): opening a pipe must not wait.
		fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
		const stat = fstatSync(fd);
		if (!stat.isFile()) return failed("is not a regular file");
		const start = Math.max(stat.size - maxBytes, 0);
		const buf = Buffer.alloc(stat.size - start);
		let length = 0;
		while (length < buf.length) {
			const n = readSync(fd, buf, length, buf.length - length, start + length);
			if (n === 0) break;
			length += n;
		}
		const text = buf.toString("utf-8", 0, length);
		// The first line is cut somewhere; what is left of it could even look
		// like the heading of an entry.
		if (start === 0) return read(text);
		const nl = text.indexOf("\n");
		return read(nl === -1 ? "" : text.slice(nl + 1));
	} catch (e) {
		if (e.code === "ENOENT") return read("");
		return failed(`cannot be read (${e.code || "unknown error"})`);
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

// ─── Summary for /start + badi agent status ───

/**
 * Parse a watcher report file and return entries newer than `sinceMs` ago.
 * Returns [{timestamp, overall, lines: string[]}].
 */
export function readRecentEntries(reportPath, sinceMs) {
	return recentEntries(readReportTail(reportPath), sinceMs);
}

function recentEntries(content, sinceMs) {
	const cutoff = Date.now() - sinceMs;
	const entries = [];
	const blocks = content.split(/^## /m).slice(1);
	for (const b of blocks) {
		// Only the heading goes through an expression. One that also looks for
		// the end of the body takes quadratic time on a long run of newlines.
		const nl = b.indexOf("\n");
		if (nl === -1) continue;
		const m = b.slice(0, nl).match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) — (\w+)$/);
		if (!m) continue;
		const [_, timestamp, overall] = m;
		const [datePart, timePart] = timestamp.split(" ");
		const [y, mo, d] = datePart.split("-").map(Number);
		const [h, mi] = timePart.split(":").map(Number);
		const when = new Date(y, mo - 1, d, h, mi).getTime();
		if (when < cutoff) continue;
		entries.push({
			timestamp,
			overall: overall.toLowerCase(),
			lines: b
				.slice(nl + 1)
				.trim()
				.split("\n"),
		});
	}
	return entries;
}

function emptySummary(name) {
	return {
		name,
		reportPath: null,
		total: 0,
		alerts: 0,
		latest: null,
		alertEntries: [],
	};
}

/**
 * Set on a summary when the watcher's own report could not be reached or read.
 * A symbol, so that it is not part of the JSON output.
 */
export const REPORT_UNREACHABLE = Symbol("report unreachable");

/** Add an alert that status found itself, as of now. */
function addAlert(summary, line) {
	const entry = { timestamp: ts(), overall: "alert", lines: [line] };
	summary.alertEntries.push(entry);
	summary.alerts++;
	summary.total++;
	summary.latest = entry;
}

// Throws when the report cannot be reached, or is there and cannot be read: an
// alert it recorded would otherwise be shown as "OK".
function summaryOf(projectRoot, name, reportTo, sinceMs) {
	const { path: reportPath, rel } = locateReport(projectRoot, reportTo);
	const { text, problem } = readTail(reportPath, MAX_REPORT_BYTES);
	if (problem) throw new Error(`report_to: ${printable(rel)} ${problem}`);
	const entries = recentEntries(text, sinceMs);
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
	let summary;
	try {
		summary = summaryOf(projectRoot, name, `${REPORT_DIR}/${name}.md`, sinceMs);
	} catch (e) {
		summary = emptySummary(name);
		addAlert(summary, `- [FAIL] ${e.message}`);
		summary[REPORT_UNREACHABLE] = true;
	}
	return summary.total > 0 ? summary : null;
}

/**
 * The summary of one watcher file, or null when there is nothing to say.
 *
 * A report that cannot be reached or read is an alert, not a reason to leave the
 * watcher out: its runs fail for the same reason and record nothing, so this
 * is where that shows. The same goes for a watcher file that is a link.
 */
function fileSummary(projectRoot, file, sinceMs) {
	const fileName = basename(file, ".md");
	let w;
	try {
		w = loadWatcher(file, { root: projectRoot });
	} catch (e) {
		const summary = fallbackSummary(projectRoot, fileName, sinceMs);
		if (e?.code !== "LINK") return summary;
		const refused = summary ?? emptySummary(fileName);
		addAlert(refused, `- [FAIL] watcher: ${e.message}`);
		// Which report it names is not read either.
		refused[REPORT_UNREACHABLE] = true;
		return refused;
	}
	try {
		return summaryOf(projectRoot, w.name, w.reportTo, sinceMs);
	} catch (e) {
		// A refused scheduled run then left its alert in the default report.
		const isDefault = w.reportTo === `${REPORT_DIR}/${fileName}.md`;
		const summary =
			(!isDefault && fallbackSummary(projectRoot, fileName, sinceMs)) ||
			emptySummary(w.name);
		summary.name = w.name;
		summary[REPORT_UNREACHABLE] = true;
		const line = `- [FAIL] ${e.message}`;
		// The default report can be behind the same link.
		if (!summary.alertEntries.some((a) => a.lines.includes(line))) {
			addAlert(summary, line);
		}
		return summary;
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
 *
 * Throws ProjectFsError when .claude/watchers, or .claude, is a link.
 */
export function summarizeRecent(projectRoot, sinceMs = 24 * 3600 * 1000) {
	const files = listWatcherFiles(projectRoot);
	// By file name: the name a job is registered and pinned under. The value
	// is null when there is nothing to say about that watcher.
	const byFile = new Map();
	for (const f of files) {
		byFile.set(basename(f, ".md"), fileSummary(projectRoot, f, sinceMs));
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
			summary = emptySummary(name);
			byFile.set(name, summary);
		}
		// The refused run's own alert is in the window: that one is shown.
		if (hasPinAlert(summary)) continue;
		const { why, next } = refusalAdvice(name, pinned);
		addAlert(summary, `- [FAIL] pin: Not running: ${why}. ${next}`);
	}
	return [...byFile.values()].filter(Boolean);
}
