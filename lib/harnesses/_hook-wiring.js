// How a project's .claude/settings.json calls badi's hook scripts, and how
// `badi update` brings old registrations up to date.
//
// Refreshing the scripts in .claude/hooks is not enough: a settings.json from
// an older badi still calls the .sh hooks of v1.0 to v1.22, or the .mjs hooks
// by a relative path (v1.23.0 to v1.34.2), and runs none of the current ones.
//
// settings.json is project content and therefore untrusted. The rewrite is a
// lookup in the constant table below: the decoded command has to EQUAL an old
// form, and what replaces it is a constant as well. Nothing taken from the
// project ends up in the output, and a command the table does not know stays
// as it is. The new text is spliced into the original one, so every other byte
// (indentation, key order, line endings) is kept.

import {
	closeSync,
	constants,
	fstatSync,
	openSync,
	readFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	projectDir,
	projectEntry,
	toProjectRel,
	writeProjectFile,
} from "../project-fs.js";

export const SETTINGS_REL = ".claude/settings.json";
export const LOCAL_SETTINGS_REL = ".claude/settings.local.json";
const MAX_SETTINGS_BYTES = 1024 * 1024;
const MAX_DEPTH = 64;

// `timeout` is in SECONDS: "Seconds before canceling",
// https://code.claude.com/docs/en/hooks#common-fields. A PreToolUse hook that
// is cancelled does not block the call, so these leave room for a loaded
// machine and stay above every time budget a hook sets itself (the dependency
// audit gives the package manager 25 s and copies files before that).
//
// `sh`: badi once shipped <name>.sh and registered it as a bash command. All
// of them were later registered by a relative .mjs path.
const HOOKS = {
	"guard-bash": { event: "PreToolUse", timeout: 30, sh: true },
	"branch-guard": { event: "PreToolUse", timeout: 30, sh: true },
	"backup-before-write": { event: "PreToolUse", timeout: 30, sh: true },
	"completeness-gate": { event: "PreToolUse", timeout: 30, sh: true },
	"log-changes": { event: "PostToolUse", timeout: 15, sh: true },
	"track-usage": { event: "PostToolUse", timeout: 15, sh: true },
	"log-failures": { event: "PostToolUseFailure", timeout: 15, sh: true },
	"pre-compact-handoff": { event: "PreCompact", timeout: 30, sh: true },
	"session-reset": { event: "SessionStart", timeout: 30, sh: true },
	"dependency-audit": { event: "SessionStart", timeout: 90, sh: true },
	"post-compact-resume": { event: "SessionStart", timeout: 15, sh: true },
	"log-stop-verdict": { event: "Stop", timeout: 15, sh: true },
	"skill-router": { event: "UserPromptSubmit", timeout: 30, sh: true },
	"inject-active-plan": { event: "UserPromptSubmit", timeout: 15, sh: false },
};

/** The hooks that refuse a shell command; without them nothing is guarded. */
export const GUARD_HOOKS = ["guard-bash", "branch-guard"];

/** The command badi registers for a hook today. */
export const hookCommand = (name) =>
	`node "$CLAUDE_PROJECT_DIR/.claude/hooks/${name}.mjs"`;

/** The timeout badi registers for a hook today, in seconds. */
export const hookTimeout = (name) => HOOKS[name].timeout;

/** Every (event, exact old command) -> exact new command. */
export const HOOK_REWRITES = Object.entries(HOOKS).flatMap(
	([name, { event, sh }]) => {
		const to = hookCommand(name);
		const relative = `node .claude/hooks/${name}.mjs`;
		return [
			...(sh
				? [{ event, name, from: `bash .claude/hooks/${name}.sh`, to }]
				: []),
			{ event, name, from: relative, to },
		];
	},
);

// Both keyed by event and command together; a Map has no inherited keys.
const keyOf = (event, command) => `${event}\n${command}`;
const REWRITE_BY_KEY = new Map(
	HOOK_REWRITES.map((r) => [keyOf(r.event, r.from), r]),
);
const CURRENT_BY_KEY = new Map(
	Object.entries(HOOKS).map(([name, { event }]) => [
		keyOf(event, hookCommand(name)),
		name,
	]),
);
const EVENTS = new Set(Object.values(HOOKS).map((h) => h.event));

// Neither old value was ever a real SessionStart source, so these groups never
// ran.
const DEAD_MATCHERS = new Map([
	["new", "startup|clear"],
	["resumed", "resume|compact"],
]);

// What the templates held while the field was taken for milliseconds.
const OLD_TIMEOUTS = new Set([2000, 3000, 5000, 10000, 15000, 30000]);

const BADI_SCRIPT = new RegExp(
	`(?<![\\w-])(${Object.keys(HOOKS).join("|")})\\.(sh|mjs)(?![\\w-])`,
);

const isObject = (v) =>
	v !== null && typeof v === "object" && !Array.isArray(v);

// ─── Reading ───

/**
 * Read a settings file of the project without following a link.
 * @returns {{state: "ok"|"absent"|"error", reason?: string, text?: string,
 *   bytes?: Buffer, settings?: object}}  `reason` completes a sentence that
 *   starts with the file name
 */
export function readSettings(root, rel) {
	const error = (reason) => ({ state: "error", reason });
	let entry;
	try {
		entry = projectEntry(root, rel);
	} catch (e) {
		return error(`cannot be reached: ${e.message}`);
	}
	if (entry === null) return { state: "absent" };
	if (entry === "link") {
		return error("is a symbolic link; badi does not read or write through it");
	}
	if (entry !== "file") return error("is not a regular file");
	let bytes;
	try {
		const parts = rel.split("/");
		const name = parts.pop();
		const fd = openSync(
			join(projectDir(root, parts.join("/")), name),
			constants.O_RDONLY |
				(constants.O_NOFOLLOW ?? 0) |
				(constants.O_NONBLOCK ?? 0),
		);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile()) return error("is not a regular file");
			if (stat.size > MAX_SETTINGS_BYTES) return error("is larger than 1 MiB");
			bytes = readFileSync(fd);
		} finally {
			closeSync(fd);
		}
	} catch (e) {
		return error(`cannot be read (${e.code || "unknown error"})`);
	}
	let text;
	let settings;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
		settings = JSON.parse(text);
	} catch {
		// The parser's own message quotes the file.
		return error(
			text?.startsWith("\uFEFF")
				? "is not valid JSON (it starts with a byte order mark)"
				: "is not valid JSON",
		);
	}
	if (!isObject(settings)) return error("does not hold a JSON object");
	return { state: "ok", text, bytes, settings };
}

// ─── What is registered ───

/** The registration as one line; exec form has its arguments in `args`. */
function commandLine(hook) {
	const args = Array.isArray(hook.args) ? hook.args : [];
	return [hook.command, ...args]
		.filter((part) => typeof part === "string")
		.join(" ");
}

/**
 * Does this hook reach into .claude/hooks/ by a relative path? It resolves
 * against the directory Claude Code was started in, so it is not found from a
 * subdirectory. $CLAUDE_PROJECT_DIR (or $CLAUDE_PLUGIN_ROOT) anchors it.
 */
export function isUnanchored(hook) {
	const line = commandLine(hook);
	return (
		line.includes(".claude/hooks/") &&
		!/\$\{?CLAUDE_(PROJECT_DIR|PLUGIN_ROOT)/.test(line)
	);
}

// A command the table may speak about: a shell command in the shape the
// templates had. With `args` or another shell the same text means something
// else, and the new form might not run there.
const isPlainCommand = (hook) =>
	hook.type === "command" &&
	!Object.hasOwn(hook, "args") &&
	(!Object.hasOwn(hook, "shell") || hook.shell === "bash");

function classify(event, hook) {
	if (isPlainCommand(hook)) {
		const key = keyOf(event, hook.command);
		const current = CURRENT_BY_KEY.get(key);
		if (current) return { kind: "current", name: current };
		const old = REWRITE_BY_KEY.get(key);
		if (old) {
			const kind = old.from.endsWith(".sh") ? "legacy" : "relative";
			return { kind, name: old.name };
		}
	}
	const line = commandLine(hook).replaceAll("\\", "/");
	const script = line.includes(".claude/hooks/")
		? BADI_SCRIPT.exec(line)
		: null;
	if (!script) return { kind: "other", name: null };
	if (script[2] === "sh") return { kind: "legacy-other", name: script[1] };
	const kind = isUnanchored(hook) ? "relative-other" : "other";
	return { kind, name: script[1] };
}

/**
 * Every hook registered in a parsed settings file, in file order.
 *
 * `kind`: current | legacy (an old .sh registration the table knows) |
 * relative (an old relative .mjs one) | legacy-other, relative-other (they
 * name such a script, but not in a form the table knows) | other. `where`
 * names the place without quoting anything from the file.
 */
export function surveyHooks(settings) {
	const out = [];
	if (!isObject(settings?.hooks)) return out;
	for (const [event, groups] of Object.entries(settings.hooks)) {
		if (!Array.isArray(groups)) continue;
		const shown = EVENTS.has(event) ? event : "<another event>";
		for (const [i, group] of groups.entries()) {
			if (!Array.isArray(group?.hooks)) continue;
			for (const [j, hook] of group.hooks.entries()) {
				if (!isObject(hook)) continue;
				out.push({
					event,
					group: i,
					index: j,
					where: `hooks.${shown}[${i}].hooks[${j}]`,
					matcher: group.matcher,
					hook,
					...classify(event, hook),
				});
			}
		}
	}
	return out;
}

/**
 * Whether a tool matcher covers `tool`, by the rules of the hooks page: empty,
 * "*" and absent match all; plain names are a list; the rest is an unanchored
 * regular expression.
 */
function matcherCovers(matcher, tool) {
	if (matcher === undefined || matcher === "" || matcher === "*") return true;
	if (typeof matcher !== "string") return false;
	if (/^[\w\-\s,|]*$/.test(matcher)) {
		return matcher.split(/[|,]/).some((part) => part.trim() === tool);
	}
	try {
		return new RegExp(matcher).test(tool);
	} catch {
		return false;
	}
}

/**
 * The guard hooks that none of the given settings registers for the shell
 * tool. Quotes and braces around the directory variable make no difference to
 * whether a hook runs, so other spellings of the same command count too.
 *
 * @param {object[]} settingsList  parsed settings files
 * @param {{tool?: string, variable?: string}} [opts]
 * @returns {string[]}  hook names; empty when all guards are registered
 */
export function missingGuards(
	settingsList,
	{ tool = "Bash", variable = "CLAUDE_PROJECT_DIR" } = {},
) {
	const registered = settingsList
		.flatMap((settings) => surveyHooks(settings))
		.filter(
			(h) =>
				h.event === "PreToolUse" &&
				h.hook.type === "command" &&
				matcherCovers(h.matcher, tool),
		)
		.map((h) => commandLine(h.hook).replace(/["{}]/g, "").trim());
	return GUARD_HOOKS.filter((name) => {
		const script = `.claude/hooks/${name}.mjs`;
		return !(
			registered.includes(`node $${variable}/${script}`) ||
			registered.includes(`node ${script}`)
		);
	});
}

/** Is this registration the skill router, in any form badi ever wrote? */
export function isSkillRouter(entry) {
	return entry.name === "skill-router";
}

// ─── Positions in the JSON text ───

class ScanError extends Error {}

/**
 * Find where every value starts and ends. The text has already passed
 * JSON.parse, so this only follows its structure. A key that appears twice in
 * one object is refused: which of the two counts depends on the reader.
 */
function scanJson(text) {
	let pos = 0;
	const skipSpace = () => {
		while (/[ \t\n\r]/.test(text[pos] ?? "")) pos++;
	};
	const readString = () => {
		const start = pos++;
		while (text[pos] !== '"') pos += text[pos] === "\\" ? 2 : 1;
		pos++;
		return start;
	};
	const readValue = (depth) => {
		if (depth > MAX_DEPTH) throw new ScanError("is nested too deeply");
		skipSpace();
		const node = { start: pos, end: pos };
		if (text[pos] === "{") {
			node.members = new Map();
			pos++;
			for (skipSpace(); text[pos] !== "}"; skipSpace()) {
				if (text[pos] === ",") {
					pos++;
					skipSpace();
				}
				const key = JSON.parse(text.slice(readString(), pos));
				skipSpace();
				pos++; // the colon
				if (node.members.has(key)) {
					throw new ScanError("holds the same key twice in one object");
				}
				node.members.set(key, readValue(depth + 1));
			}
			pos++;
		} else if (text[pos] === "[") {
			node.items = [];
			pos++;
			for (skipSpace(); text[pos] !== "]"; skipSpace()) {
				if (text[pos] === ",") pos++;
				node.items.push(readValue(depth + 1));
			}
			pos++;
		} else if (text[pos] === '"') {
			readString();
		} else {
			while (/[-+.\w]/.test(text[pos] ?? "")) pos++;
		}
		node.end = pos;
		return node;
	};
	return readValue(0);
}

const nodeAt = (tree, path) =>
	path.reduce(
		(node, step) =>
			typeof step === "number" ? node.items[step] : node.members.get(step),
		tree,
	);

// ─── The rewrite ───

/**
 * Work out the new text of a settings file.
 *
 * @param {string} text  the file; valid JSON holding an object
 * @param {(name: string) => boolean} [available]  whether the current script of
 *   a hook is in place; a registration is never pointed at one that is not
 * @returns {{text: string, changes: object[], error: string|null}}
 *   `changes` holds constants only: {what: "command"|"matcher"|"timeout",
 *   event, hook?, from, to}. With `error` the text is the original one.
 */
export function rewriteSettingsText(text, available = () => true) {
	const settings = JSON.parse(text);
	const edits = [];
	const add = (path, value, change) => edits.push({ path, value, change });

	const allCurrent = new Map(); // "event/group" -> every hook is badi's, current
	for (const h of surveyHooks(settings)) {
		const { event, name, hook, kind } = h;
		const at = ["hooks", event, h.group, "hooks", h.index];
		const rewrite =
			(kind === "legacy" || kind === "relative") && available(name)
				? REWRITE_BY_KEY.get(keyOf(event, hook.command))
				: null;
		if (rewrite) {
			const { from, to } = rewrite;
			add([...at, "command"], to, {
				what: "command",
				event: rewrite.event,
				hook: name,
				from,
				to,
			});
		}
		const isCurrent = kind === "current" || rewrite !== null;
		if (isCurrent && OLD_TIMEOUTS.has(hook.timeout)) {
			const to = hookTimeout(name);
			add([...at, "timeout"], to, {
				what: "timeout",
				event: HOOKS[name].event,
				hook: name,
				from: hook.timeout,
				to,
			});
		}
		const group = `${event}/${h.group}`;
		allCurrent.set(group, (allCurrent.get(group) ?? true) && isCurrent);
	}

	// The matcher changes only when nothing but current badi hooks is behind it:
	// it would wake whatever else sits in the group.
	const sessions = settings.hooks?.SessionStart;
	for (const [i, group] of (Array.isArray(sessions)
		? sessions
		: []
	).entries()) {
		const to = DEAD_MATCHERS.get(group?.matcher);
		if (!to || !allCurrent.get(`SessionStart/${i}`)) continue;
		if (!group.hooks.every(isObject)) continue;
		add(["hooks", "SessionStart", i, "matcher"], to, {
			what: "matcher",
			event: "SessionStart",
			from: group.matcher,
			to,
		});
	}

	const refuse = (error) => ({ text, changes: [], error });
	if (edits.length === 0) return { text, changes: [], error: null };
	let result = "";
	try {
		const tree = scanJson(text);
		const spans = edits
			.map((e) => ({ ...nodeAt(tree, e.path), value: e.value }))
			.sort((a, b) => a.start - b.start);
		let done = 0;
		for (const { start, end, value } of spans) {
			result += text.slice(done, start) + JSON.stringify(value);
			done = end;
		}
		result += text.slice(done);
	} catch (e) {
		return refuse(
			e instanceof ScanError ? e.message : "could not be taken apart safely",
		);
	}
	// Self-check: the same document, apart from the intended values.
	const expected = JSON.parse(text);
	for (const { path, value } of edits) {
		const last = path[path.length - 1];
		const parent = path.slice(0, -1).reduce((v, step) => v[step], expected);
		parent[last] = value;
	}
	let same = false;
	try {
		same = isDeepStrictEqual(JSON.parse(result), expected);
	} catch {
		/* not even JSON */
	}
	if (!same) return refuse("could not be changed safely");
	return { text: result, changes: edits.map((e) => e.change), error: null };
}

/**
 * Save a file that is about to change into the backup directory of this
 * update, as it is now, readable by the user only: settings can hold tokens.
 *
 * @param {object} backup  see hookBackup() in lib/helpers.js
 */
export function saveBackup(root, backup, name, bytes, mode = 0o600) {
	const dir = toProjectRel(root, backup.create());
	writeProjectFile(root, `${dir}/${name}`, bytes, { ifExists: "refuse", mode });
}

const NOT_CHANGED = {
	legacy: "still runs an old .sh hook of badi",
	"legacy-other": "still runs an old .sh hook of badi",
	relative: "runs a badi hook by a relative path",
	"relative-other": "runs a badi hook by a relative path",
};

/**
 * The settings.json half of `badi update`. Runs after the hook scripts were
 * refreshed.
 *
 * @param {object} opts
 * @param {string} opts.root  the project directory
 * @param {object} opts.backup  hookBackup() shared with the hook refresh
 * @param {(name: string) => boolean} [opts.available]
 * @param {boolean} [opts.hooksReady]  false when the hook refresh failed: then
 *   settings.json is only looked at, never pointed at scripts that are stale
 * @param {boolean} [opts.dryRun]
 * @returns {{changes: object[], warnings: string[], error: string|null,
 *   legacyLeft: number, saved: boolean, sessionHooks: boolean,
 *   auditWakes: boolean,
 *   scriptsUnused: boolean, planAvailable: boolean}}
 *   `error`: settings.json could not be read or written, and was left alone.
 *   `legacyLeft`: how many .sh registrations are (or would be) still there.
 */
export function updateHookWiring({
	root,
	backup,
	available,
	hooksReady = true,
	dryRun = false,
}) {
	const out = {
		changes: [],
		warnings: [],
		error: null,
		legacyLeft: 0,
		saved: false,
		sessionHooks: false,
		auditWakes: false,
		scriptsUnused: false,
		planAvailable: false,
	};
	const file = readSettings(root, SETTINGS_REL);
	if (file.state === "absent") return out;
	if (file.state === "error") {
		out.error = `${SETTINGS_REL} ${file.reason}`;
		return out;
	}
	let after = file.settings;
	const plan = rewriteSettingsText(file.text, available);
	if (!hooksReady) {
		if (plan.changes.length > 0) {
			out.warnings.push(
				`${SETTINGS_REL} still has old hook registrations; they are updated once the hook scripts could be refreshed`,
			);
		}
		out.legacyLeft = surveyHooks(after).filter((h) =>
			h.kind.startsWith("legacy"),
		).length;
		return out;
	}
	if (plan.error) {
		out.error = `${SETTINGS_REL} ${plan.error}`;
	} else if (plan.changes.length > 0) {
		try {
			if (dryRun) {
				const problem = backup.problem();
				if (problem) throw new Error(problem);
			} else {
				saveBackup(root, backup, "settings.json", file.bytes);
				out.saved = true;
				const now = readSettings(root, SETTINGS_REL);
				if (!now.bytes?.equals(file.bytes)) {
					throw new Error("it changed while badi was reading it");
				}
				writeProjectFile(root, SETTINGS_REL, plan.text);
			}
			out.changes = plan.changes;
			after = JSON.parse(plan.text);
		} catch (e) {
			out.error = `${SETTINGS_REL} was not changed: ${e.message}`;
		}
	}

	const survey = surveyHooks(after);
	const seen = new Set();
	for (const h of survey) {
		if (h.kind.startsWith("legacy")) out.legacyLeft++;
		if (NOT_CHANGED[h.kind]) {
			out.warnings.push(
				`${h.where} ${NOT_CHANGED[h.kind]} and was left as it is: edit it by hand`,
			);
		} else if (h.kind === "current") {
			const key = keyOf(`${h.event}/${h.matcher}`, h.name);
			if (seen.has(key)) {
				out.warnings.push(
					`${h.where} registers ${h.name} a second time: remove one of the two`,
				);
			}
			seen.add(key);
		}
	}
	const made = (what, test) =>
		out.changes.some((c) => c.what === what && test(c));
	out.sessionHooks = made("matcher", () => true);
	out.auditWakes =
		made("matcher", (c) => c.from === "new") &&
		survey.some((h) => h.name === "dependency-audit");
	const local = readSettings(root, LOCAL_SETTINGS_REL);
	out.scriptsUnused =
		out.legacyLeft === 0 &&
		made("command", (c) => c.from.endsWith(".sh")) &&
		!surveyHooks(local.settings).some((h) => h.kind.startsWith("legacy"));
	out.planAvailable =
		out.changes.length > 0 &&
		!survey.some((h) => h.name === "inject-active-plan");
	return out;
}

// ─── badi doctor ───

const FIX =
	"fix: badi update  (rewrites the old hook commands; a copy of settings.json is saved first)";
const warnWith = (detail) => ({ status: "warn", detail });

/**
 * The doctor checks about how the hooks are registered. Each `fn` returns true,
 * { detail } for a failure, or { status: "warn", detail }.
 *
 * @param {string} root  the project directory
 * @returns {{label: string, fn: () => true | object}[]}
 */
export function wiringChecks(root) {
	const files = [SETTINGS_REL, LOCAL_SETTINGS_REL].map((rel) => ({
		rel,
		...readSettings(root, rel),
	}));
	const entries = files.flatMap(({ rel, settings }) =>
		surveyHooks(settings).map((h) => ({ ...h, rel, at: `${rel}: ${h.where}` })),
	);
	const unread = files
		.filter((f) => f.state === "error")
		.map((f) => `${f.rel} ${f.reason}`);
	// `badi update` changes settings.json only, and only the forms it knows.
	const fixes = (list, fixable) => {
		const byUpdate = list.filter((h) => h.rel === SETTINGS_REL && fixable(h));
		return [
			...(byUpdate.length > 0 ? [FIX] : []),
			...(byUpdate.length < list.length
				? [
						"fix: edit by hand what badi update does not change: entries in settings.local.json and commands in a form badi never wrote",
					]
				: []),
		];
	};
	const known = (h) => h.kind === "legacy" || h.kind === "relative";

	return [
		{
			label:
				"settings.json calls the current hook scripts, not the old .sh ones",
			fn: () => {
				const old = entries.filter((h) => h.kind.startsWith("legacy"));
				if (old.length > 0) {
					return {
						detail: [
							...old.map((h) => `${h.at} runs the old ${h.name}.sh`),
							...fixes(old, known),
						],
					};
				}
				return unread.length === 0 ? true : warnWith(unread);
			},
		},
		{
			label: "hook commands are project-root anchored",
			fn: () => {
				const relative = entries.filter((h) => isUnanchored(h.hook));
				if (relative.length === 0) {
					return files[0].state === "ok" ? true : warnWith(unread);
				}
				return warnWith([
					...relative.map(
						(h) =>
							`${h.at} uses a relative path and fails when Claude Code starts in a subdirectory`,
					),
					...fixes(relative, known),
				]);
			},
		},
		{
			label: "SessionStart matchers name real session sources",
			fn: () => {
				const dead = files.flatMap(({ rel, settings }) => {
					const groups = settings?.hooks?.SessionStart;
					if (!Array.isArray(groups)) return [];
					return [...groups.entries()]
						.filter(([, g]) => DEAD_MATCHERS.has(g?.matcher))
						.map(([i, g]) => ({
							rel,
							line: `${rel}: hooks.SessionStart[${i}] has the matcher "${g.matcher}", which never matches; use "${DEAD_MATCHERS.get(g.matcher)}"`,
						}));
				});
				if (dead.length === 0) return true;
				return warnWith([
					...dead.map((d) => d.line),
					"fix: badi update  (changes the matcher where only badi hooks are behind it)",
				]);
			},
		},
		{
			label: "hook timeouts are in seconds",
			fn: () => {
				const old = entries.filter(
					(h) =>
						["current", "legacy", "relative"].includes(h.kind) &&
						OLD_TIMEOUTS.has(h.hook.timeout),
				);
				if (old.length === 0) return true;
				return warnWith([
					...old.map(
						(h) =>
							`${h.at} (${h.name}) has a timeout of ${h.hook.timeout}; Claude Code reads that as seconds, not milliseconds`,
					),
					...fixes(old, () => true),
				]);
			},
		},
		{
			label: "guard-bash and branch-guard are registered for the Bash tool",
			fn: () => {
				const missing = missingGuards(
					files.filter((f) => f.state === "ok").map((f) => f.settings),
				);
				if (missing.length === 0) return true;
				return warnWith([
					`no settings file of this project registers ${missing.join(" or ")} for the Bash tool`,
					"having the scripts in .claude/hooks is not enough: they are not running in this project unless they are registered at user level or through the badi plugin",
					...missing.map(
						(name) =>
							`to register it, add under hooks.PreToolUse, matcher "Bash": ${JSON.stringify({ type: "command", command: hookCommand(name), timeout: hookTimeout(name) })}`,
					),
				]);
			},
		},
		{
			label: "hooks are not switched off (disableAllHooks)",
			fn: () => {
				const off = files.filter((f) => f.settings?.disableAllHooks === true);
				if (off.length === 0) return true;
				return warnWith(
					off.map((f) => `${f.rel} sets disableAllHooks: no hook runs`),
				);
			},
		},
	];
}
