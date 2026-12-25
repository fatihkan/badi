import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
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
import { pinnedNames } from "./pin.js";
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
	appendFileSync(path, `${lines.join("\n")}\n`);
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

/** Collect recent-warning summary across all watchers under projectRoot. */
export function summarizeRecent(projectRoot, sinceMs = 24 * 3600 * 1000) {
	const files = listWatcherFiles(projectRoot);
	const summary = [];
	const seen = new Set();
	for (const f of files) {
		const fileName = basename(f, ".md");
		seen.add(fileName);
		try {
			const w = loadWatcher(f);
			const reportPath = resolveReportPath(projectRoot, w.reportTo);
			summary.push(summaryOf(w.name, reportPath, sinceMs));
		} catch {
			const fallback = fallbackSummary(projectRoot, fileName, sinceMs);
			if (fallback) summary.push(fallback);
		}
	}
	// Installed here, but the file is gone.
	for (const name of pinnedNames(projectRoot)) {
		if (seen.has(name)) continue;
		const fallback = fallbackSummary(projectRoot, name, sinceMs);
		if (fallback) summary.push(fallback);
	}
	return summary;
}
