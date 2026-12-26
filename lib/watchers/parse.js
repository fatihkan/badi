import { existsSync, readFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import { plainEntry } from "../project-entry.js";
import {
	listProjectDir,
	ProjectFsError,
	readProjectText,
	toProjectRel,
} from "../project-fs.js";
import { printable } from "./printable.js";
import { isInside } from "./safe-fs.js";

/**
 * Minimal YAML-ish frontmatter parser for watcher markdown files.
 * Intentionally narrow: supports the subset we document in README/issue #55.
 *
 * Accepted forms:
 *   key: value                 (scalar)
 *   key:                       (then indented list items follow)
 *     - item
 *     - key: value              (nested object in list)
 *       other: value
 *   active: true / false
 *   every: 15m | 1h | daily | "cron:<expression>"
 *
 * Error messages quote text from the file through printable(): they are
 * printed to a terminal (`badi agent list`, a failed install or run).
 */

const VALID_TYPES = ["git", "shell", "file", "log", "http"];
const EVERY_UNITS = { s: 1, m: 60, h: 3600 };

export class WatcherError extends Error {}

// ─── Report path containment ───
//
// A watcher file can arrive with a cloned repository, so `report_to` is
// untrusted input. The runner creates and appends to that path, and the
// appended lines carry text from the watcher itself — which makes an
// unconstrained `report_to` an append-anywhere primitive (shell startup
// files, git hooks, CLAUDE.md, agent prompts). Reports are therefore confined
// to one directory and one extension.

export const REPORT_DIR = ".claude/workspace/watcher-reports";
const REPORT_DIR_PARTS = REPORT_DIR.split("/");

/**
 * Lexical check, no filesystem access: `report_to` must be a relative path to
 * a `.md` file under REPORT_DIR. Throws WatcherError otherwise.
 */
export function assertReportTo(reportTo) {
	if (typeof reportTo !== "string" || !reportTo || reportTo.includes("\0")) {
		throw new WatcherError("report_to must be a non-empty path");
	}
	// Anchor to a fixed fake root so the check does not depend on the cwd.
	const fakeRoot = resolve(sep, "badi-project-root");
	const allowed = join(fakeRoot, ...REPORT_DIR_PARTS);
	if (
		isAbsolute(reportTo) ||
		!isInside(allowed, resolve(fakeRoot, reportTo)) ||
		extname(reportTo).toLowerCase() !== ".md"
	) {
		throw new WatcherError(
			`report_to must be a .md file under ${REPORT_DIR}/ (got: ${printable(reportTo)})`,
		);
	}
}

/**
 * Resolve `report_to` against the project root for reading or writing.
 * Repeats the lexical check. A repository can commit a symlink, so none may
 * sit at the report or at any directory above it, wherever it leads. Throws
 * WatcherError otherwise.
 *
 * `exists` says whether there is a report at that place already.
 */
export function locateReport(root, reportTo) {
	assertReportTo(reportTo);
	try {
		const rel = toProjectRel(root, reportTo);
		return {
			rel,
			path: resolve(root, reportTo),
			exists: plainEntry(root, rel) !== null,
		};
	} catch (e) {
		if (!(e instanceof ProjectFsError)) throw e;
		throw new WatcherError(`report_to: ${e.message}`);
	}
}

export function resolveReportPath(root, reportTo) {
	return locateReport(root, reportTo).path;
}

function tokenize(lines) {
	return lines.map((raw) => {
		// "." matches none of these, and a line that holds one can look like two
		// lines, or like another line, in an editor.
		if (/[\r\u2028\u2029]/.test(raw)) {
			throw new WatcherError(
				`YAML parse error: line break character inside a line: ${printable(raw)}`,
			);
		}
		const match = raw.match(/^(\s*)(.*)$/);
		return { indent: match[1].length, content: match[2], raw };
	});
}

function parseScalar(v) {
	if (v === "true") return true;
	if (v === "false") return false;
	if (v === "null") return null;
	if (/^-?\d+$/.test(v)) return Number.parseInt(v, 10);
	if (/^-?\d+\.\d+$/.test(v)) return Number.parseFloat(v);
	if (
		(v.startsWith('"') && v.endsWith('"')) ||
		(v.startsWith("'") && v.endsWith("'"))
	) {
		return v.slice(1, -1);
	}
	return v;
}

function parseBlock(tokens, start, baseIndent) {
	const obj = {};
	let i = start;
	while (i < tokens.length) {
		const t = tokens[i];
		if (t.content === "") {
			i++;
			continue;
		}
		if (t.indent < baseIndent) break;
		if (t.indent > baseIndent) {
			i++;
			continue;
		}
		if (t.content.startsWith("- ")) break;
		const colon = t.content.indexOf(":");
		if (colon === -1) {
			throw new WatcherError(`YAML parse error: ${printable(t.raw)}`);
		}
		const key = t.content.slice(0, colon).trim();
		const value = t.content.slice(colon + 1).trim();
		if (value) {
			obj[key] = parseScalar(value);
			i++;
			continue;
		}
		// empty value → look at the next line: either a list or a nested object
		const next = tokens[i + 1];
		if (!next || next.indent <= baseIndent) {
			obj[key] = null;
			i++;
			continue;
		}
		if (next.content.startsWith("- ")) {
			const { list, nextIndex } = parseList(tokens, i + 1, next.indent);
			obj[key] = list;
			i = nextIndex;
		} else {
			const { obj: sub, nextIndex } = (() => {
				const sub = parseBlock(tokens, i + 1, next.indent);
				let j = i + 1;
				while (
					j < tokens.length &&
					tokens[j].content !== "" &&
					tokens[j].indent >= next.indent
				)
					j++;
				return { obj: sub, nextIndex: j };
			})();
			obj[key] = sub;
			i = nextIndex;
		}
	}
	return obj;
}

function parseList(tokens, start, baseIndent) {
	const list = [];
	let i = start;
	while (i < tokens.length) {
		const t = tokens[i];
		if (t.content === "") {
			i++;
			continue;
		}
		if (t.indent < baseIndent) break;
		if (t.indent > baseIndent) {
			i++;
			continue;
		}
		if (!t.content.startsWith("- ")) break;
		const firstKeyLine = t.content.slice(2);
		const colon = firstKeyLine.indexOf(":");
		if (colon === -1) {
			// plain list value
			list.push(parseScalar(firstKeyLine.trim()));
			i++;
			continue;
		}
		const key = firstKeyLine.slice(0, colon).trim();
		const value = firstKeyLine.slice(colon + 1).trim();
		const item = {};
		item[key] = value ? parseScalar(value) : null;
		i++;
		// lines continuing at baseIndent+2 are fields of the same item
		const itemIndent = baseIndent + 2;
		while (i < tokens.length) {
			const nt = tokens[i];
			if (nt.content === "") {
				i++;
				continue;
			}
			if (nt.indent < itemIndent) break;
			if (nt.content.startsWith("- ") && nt.indent === baseIndent) break;
			if (nt.indent === itemIndent) {
				const c = nt.content.indexOf(":");
				if (c === -1) break;
				const k = nt.content.slice(0, c).trim();
				const v = nt.content.slice(c + 1).trim();
				item[k] = v ? parseScalar(v) : null;
			}
			i++;
		}
		list.push(item);
	}
	return { list, nextIndex: i };
}

export function parseFrontmatter(content) {
	const lines = content.split(/\r?\n/);
	if (lines[0].trim() !== "---") {
		throw new WatcherError("Frontmatter not found (must start with ---)");
	}
	let end = -1;
	for (let i = 1; i < lines.length; i++) {
		if (lines[i].trim() === "---") {
			end = i;
			break;
		}
	}
	if (end === -1) throw new WatcherError("Frontmatter closing not found");
	const body = lines.slice(end + 1).join("\n");
	const tokens = tokenize(lines.slice(1, end));
	const meta = parseBlock(tokens, 0, 0);
	return { meta, body };
}

/**
 * Parse and validate a watcher markdown file.
 * Throws WatcherError on any malformed / unsafe definition.
 *
 * With `content`, that text is parsed and the file is not read: a caller that
 * has already read and checked the bytes (a scheduled run comparing them with
 * the pin) must get exactly those bytes parsed, not a second read of a file
 * that can have changed in between.
 *
 * With `root`, the file belongs to that project and is read by its rule: a
 * link at the file or at a directory above it is an error (ProjectFsError).
 */
export function loadWatcher(filePath, { content, root } = {}) {
	let text = content;
	if (text === undefined) {
		if (root !== undefined) {
			text = readProjectText(root, toProjectRel(root, filePath));
		} else {
			text = existsSync(filePath) ? readFileSync(filePath, "utf-8") : null;
		}
		if (text === null)
			throw new WatcherError(`Watcher file not found: ${filePath}`);
	}
	const { meta, body } = parseFrontmatter(text);
	return validateWatcher(
		{
			...meta,
			_filePath: filePath,
			_defaultName: basename(filePath, ".md"),
			notes: body.trim() || null,
		},
		{ filePath },
	);
}

export function validateWatcher(w, { filePath } = {}) {
	const name = w.name || w._defaultName;
	if (!name) throw new WatcherError(`name empty (${filePath || ""})`);
	if (!/^[a-z0-9][a-z0-9-]{1,63}$/i.test(name)) {
		throw new WatcherError(
			`Invalid name ${printable(name)}: letters/digits/hyphen, 2-64 chars.`,
		);
	}
	const active = w.active !== false;
	const every = w.every || "15m";
	parseEvery(every); // validate format

	const watches = Array.isArray(w.watch) ? w.watch : [];
	if (!watches.length) throw new WatcherError(`${name}: watch list empty`);
	for (const [i, c] of watches.entries()) {
		if (!c || typeof c !== "object")
			throw new WatcherError(`${name}: watch[${i}] is not an object`);
		if (!VALID_TYPES.includes(c.type))
			throw new WatcherError(
				`${name}: watch[${i}].type invalid (${printable(c.type)}) — valid: ${VALID_TYPES.join(", ")}`,
			);
	}

	const reportTo = w.report_to || `${REPORT_DIR}/${name}.md`;
	try {
		assertReportTo(reportTo);
	} catch (e) {
		throw new WatcherError(`${name}: ${e.message}`);
	}

	return {
		name,
		description: w.description || "",
		active,
		every,
		watches,
		reportTo,
		notify: w.notify || [],
		notes: w.notes || null,
		filePath: w._filePath || filePath || null,
	};
}

// What may follow "cron:": the characters a cron expression is made of
// (fields of digits, names, "*", "/", "," and "-", separated by spaces). The
// value is shown on the terminal and nothing else belongs in one.
const CRON_SPEC_RE = /^cron:[A-Za-z0-9*/,\- ]+$/;

/** "15m" → 900, "1h" → 3600, "daily" → 86400, "cron:..." → null (cron expr) */
export function parseEvery(spec) {
	if (typeof spec !== "string" || !spec)
		throw new WatcherError(`Invalid every: ${printable(spec)}`);
	if (spec === "daily") return 86400;
	if (spec === "hourly") return 3600;
	if (spec.startsWith("cron:")) {
		if (!CRON_SPEC_RE.test(spec)) {
			throw new WatcherError(
				`Invalid every format: ${printable(spec)} (after "cron:" only letters, digits, "*", "/", ",", "-" and spaces)`,
			);
		}
		return null; // raw cron expr
	}
	const m = spec.match(/^(\d+)([smh])$/);
	if (!m) throw new WatcherError(`Invalid every format: ${printable(spec)}`);
	const n = Number.parseInt(m[1], 10);
	const seconds = n * EVERY_UNITS[m[2]];
	if (seconds < 60) throw new WatcherError(`every must be >= 60s: ${spec}`);
	return seconds;
}

/**
 * List all watcher files under .claude/watchers/. Throws ProjectFsError when
 * that directory, or .claude, is a link. A link at a single file is listed;
 * loadWatcher with `root` refuses it.
 */
export function listWatcherFiles(projectRoot) {
	const dir = join(projectRoot, ".claude", "watchers");
	return (listProjectDir(projectRoot, ".claude/watchers") ?? [])
		.filter((e) => e.name.endsWith(".md"))
		.map((e) => join(dir, e.name));
}

export { VALID_TYPES };
