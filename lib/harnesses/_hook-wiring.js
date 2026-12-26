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
	existsSync,
	fstatSync,
	openSync,
	readFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	printable,
	projectDir,
	projectEntry,
	toProjectRel,
	writeProjectFile,
} from "../project-fs.js";
import { realDir } from "../watchers/safe-fs.js";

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

// What the templates held while the field was taken for milliseconds. Only these
// are changed; any other value was somebody's own choice.
const OLD_TIMEOUTS = new Set([2000, 3000, 5000, 10000, 15000, 30000]);

// From here on a timeout was most likely meant as milliseconds.
const LOOKS_LIKE_MS = 1000;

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

const slashes = (path) => path.replaceAll("\\", "/");

/**
 * The words of the registration, without their quotes. Good enough to look at
 * the path of a script; it is no shell. A single-quoted "$" stays quoted: the
 * shell does not expand it.
 */
function commandWords(hook) {
	if (Array.isArray(hook.args)) {
		return [hook.command, ...hook.args].filter((w) => typeof w === "string");
	}
	if (typeof hook.command !== "string") return [];
	const words = hook.command.match(/(?:"[^"]*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? [];
	return words.map((word) =>
		word.replace(
			/"([^"]*)"|'([^'$]*)'|\\([\s"'$\\])/g,
			(_all, double, single, escaped) => double ?? single ?? escaped,
		),
	);
}

const ABSOLUTE = /^(?:\/|[A-Za-z]:\/|~\/|\$HOME\/|\$\{HOME\}\/)/;

const CLAUDE_ANCHOR = /\$\{?CLAUDE_(PROJECT_DIR|PLUGIN_ROOT)/;

/**
 * Does this hook reach into .claude/hooks/ by a relative path? It resolves
 * against the directory Claude Code was started in, so it is not found from a
 * subdirectory. $CLAUDE_PROJECT_DIR (or $CLAUDE_PLUGIN_ROOT) anchors it, and an
 * absolute path does not depend on that directory either.
 *
 * @param {object} hook
 * @param {{anchor?: RegExp, dir?: string}} [opts]  the variables and the
 *   directory of another harness
 */
export function isUnanchored(
	hook,
	{ anchor = CLAUDE_ANCHOR, dir = ".claude/hooks/" } = {},
) {
	if (anchor.test(commandLine(hook))) return false;
	return commandWords(hook)
		.map(slashes)
		.some((word) => word.includes(dir) && !ABSOLUTE.test(word));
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
	const line = slashes(commandLine(hook));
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

/** Is `path` the script `rel` of the project itself, written out in full? */
function isOwnScript(path, rel, root) {
	if (!root || !path.endsWith(`/${rel}`)) return false;
	const dir = path.slice(0, -rel.length - 1) || "/";
	// "//host/share" would be looked up on the network.
	if (!isAbsolute(dir) || dir.startsWith("//")) return false;
	return realDir(dir) === realDir(root);
}

/** Why a registered guard still does not stop a command, or null. */
function guardProblem(hook) {
	const reasons = [];
	for (const field of ["async", "asyncRewake"]) {
		if (hook[field]) {
			reasons.push(
				`"${field}" lets the command start without waiting for the hook, which can then no longer block it`,
			);
		}
	}
	if (Object.hasOwn(hook, "if")) {
		reasons.push(
			'the "if" field limits it to some commands, and all others pass unchecked',
		);
	}
	if (typeof hook.timeout === "number" && hook.timeout < 1) {
		reasons.push(
			"its timeout is below 1 second, and a hook that is cancelled blocks nothing",
		);
	}
	return reasons.length > 0 ? reasons.join("; ") : null;
}

/**
 * The registrations of guard hooks for the shell tool. Quotes and braces around
 * the directory variable make no difference to whether a hook runs, so other
 * spellings of the same command count too, and so does the absolute path of the
 * project's own script.
 *
 * @param {object} settings  a parsed settings file
 * @returns {object[]}  survey entries with `guard` (the hook's name) and
 *   `problem` (why this entry does not protect, or null)
 */
function guardEntries(
	settings,
	{
		tool = "Bash",
		variable = "CLAUDE_PROJECT_DIR",
		root = null,
		disabledBy = () => null,
	} = {},
) {
	return surveyHooks(settings).flatMap((h) => {
		if (h.event !== "PreToolUse" || h.hook.type !== "command") return [];
		if (!matcherCovers(h.matcher, tool)) return [];
		const [program, path, ...more] = commandWords(h.hook);
		if (program !== "node" || path === undefined || more.length > 0) return [];
		const script = slashes(path).replace(/[{}]/g, "");
		const guard = GUARD_HOOKS.find((name) => {
			const rel = `.claude/hooks/${name}.mjs`;
			return (
				script === `$${variable}/${rel}` ||
				script === rel ||
				isOwnScript(slashes(path), rel, root)
			);
		});
		if (!guard) return [];
		const problems = [guardProblem(h.hook), disabledBy(h, settings)];
		const problem = problems.filter(Boolean).join("; ") || null;
		return [{ ...h, guard, problem }];
	});
}

/**
 * What is wrong with the guards of a project, for doctor and update.
 *
 * @param {{rel: string, settings?: object}[]} files
 * @param {{tool?: string, variable?: string, root?: string,
 *   disabledBy?: (entry: object, settings: object) => string|null}} [opts]
 *   `disabledBy` knows how a harness switches a single hook off
 * @returns {{weak: string[], unregistered: string[]}}  `weak`: one line per
 *   entry that is there and does not protect; `unregistered`: the guards
 *   without any entry
 */
export function guardFindings(files, opts) {
	const entries = files.flatMap(({ rel, settings }) =>
		guardEntries(settings, opts).map((h) => ({ ...h, rel })),
	);
	const weak = entries.filter((h) => h.problem !== null);
	return {
		weak: [
			...weak
				.slice(0, MAX_WEAK_LINES)
				.map(
					(h) =>
						`${h.rel}: ${h.where} registers ${h.guard}, but this entry does not protect: ${h.problem}`,
				),
			...(weak.length > MAX_WEAK_LINES
				? [`and ${weak.length - MAX_WEAK_LINES} more like these`]
				: []),
		],
		unregistered: GUARD_HOOKS.filter(
			(name) => !entries.some((h) => h.guard === name),
		),
	};
}

// A project file can hold any number of entries.
const MAX_WEAK_LINES = 10;

export const WEAK_GUARD_FIX =
	"fix: remove the field or the list entry, or raise the timeout, by hand; badi update does not change such an entry";

const readable = (f) => f.state !== "error";

/** Which files could not be read, each as a sentence. */
const unreadLines = (files) =>
	files.filter((f) => !readable(f)).map((f) => `${f.rel} ${f.reason}`);

/** The doctor result of a check whose settings file was not read. */
export const notKnown = (files) => ({
	status: "warn",
	detail: unreadLines(files).map((line) => `not known: ${line}`),
});

/**
 * What to say about unregistered guards when that is not the whole truth: a
 * file nobody could read, or a doubled key that hides a registration. Null when
 * the guards simply are not registered.
 *
 * @param {{rel: string, state?: string, reason?: string, text?: string}[]} files
 */
export function guardsUnclear(unregistered, files) {
	const unread = unreadLines(files);
	if (unread.length > 0) {
		return [
			`it is not known whether ${unregistered.join(" and ")} are registered: ${unread.join("; ")}`,
		];
	}
	const hiding = files.flatMap((f) =>
		duplicateKeys(f.text)
			.keys.filter((k) => k.aboutGuards)
			.map((k) => `${f.rel}: "${k.shown}" in line ${k.line}`),
	);
	if (hiding.length === 0) return null;
	return [
		`${unregistered.join(" and ")} do not run: a key is there twice, and only the last one counts (${hiding.join(", ")})`,
		"fix: merge the two by hand; the guards may be registered under the earlier one, so look there before you add them again",
	];
}

/** The lines doctor and update print about the guards; empty when all is well. */
function guardLines(files, root) {
	const { weak, unregistered } = guardFindings(files, { root });
	const weakLines = [...weak, ...(weak.length > 0 ? [WEAK_GUARD_FIX] : [])];
	const unclear =
		unregistered.length > 0 ? guardsUnclear(unregistered, files) : null;
	if (unclear) return [...weakLines, ...unclear];
	return [
		...weakLines,
		...(unregistered.length > 0
			? [
					`no settings file of this project registers ${unregistered.join(" or ")} for the Bash tool`,
					"having the scripts in .claude/hooks is not enough: they are not running in this project unless they are registered at user level or through the badi plugin",
				]
			: []),
		...unregistered.map(
			(name) =>
				`to register it, add under hooks.PreToolUse, matcher "Bash": ${JSON.stringify({ type: "command", command: hookCommand(name), timeout: hookTimeout(name) })}`,
		),
	];
}

export const switchedOffLines = (files) =>
	files
		.filter((f) => f.settings?.disableAllHooks === true)
		.map((f) => `${f.rel} sets disableAllHooks: no hook runs`);

/** The SessionStart groups with hooks whose matcher is no session source. */
export function deadMatchers({ rel, settings }) {
	const groups = settings?.hooks?.SessionStart;
	if (!Array.isArray(groups)) return [];
	return [...groups.entries()]
		.filter(([, g]) => DEAD_MATCHERS.has(g?.matcher) && g.hooks?.length > 0)
		.map(([index, g]) => ({
			rel,
			index,
			at: `${rel}: hooks.SessionStart[${index}]`,
			matcher: g.matcher,
			use: DEAD_MATCHERS.get(g.matcher),
		}));
}

/** Is this registration the skill router, in any form badi ever wrote? */
export function isSkillRouter(entry) {
	return entry.name === "skill-router";
}

// ─── Positions in the JSON text ───

class ScanError extends Error {}

/**
 * Find where every value starts and ends. The text has already passed
 * JSON.parse, so this only follows its structure. `onDuplicate` hears of every
 * key that appears twice in one object, with its path and where it starts.
 */
function scanJson(text, onDuplicate) {
	let pos = 0;
	const path = [];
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
				const keyStart = readString();
				const key = JSON.parse(text.slice(keyStart, pos));
				skipSpace();
				pos++; // the colon
				path.push(key);
				if (node.members.has(key)) onDuplicate([...path], keyStart);
				node.members.set(key, readValue(depth + 1));
				path.pop();
			}
			pos++;
		} else if (text[pos] === "[") {
			node.items = [];
			pos++;
			for (skipSpace(); text[pos] !== "]"; skipSpace()) {
				if (text[pos] === ",") pos++;
				path.push(node.items.length);
				node.items.push(readValue(depth + 1));
				path.pop();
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

const MAX_DUPLICATES = 5;

function describeDuplicate(text, path, keyStart) {
	const key = path.at(-1);
	const [top, event] = path;
	return {
		shown: printable(key.length > 40 ? key.slice(0, 40) : key),
		line: text.slice(0, keyStart).split("\n").length,
		aboutGuards:
			top === "hooks" && (path.length === 1 || event === "PreToolUse"),
	};
}

const duplicateReason = ({ shown, line }) =>
	`holds the same key twice in one object ("${shown}", the second time in line ${line})`;

/**
 * The keys a settings file holds twice in one object. JSON.parse takes the last
 * one without a word, so whatever stands under the earlier one does nothing.
 *
 * @param {string} [text]  valid JSON, or nothing for a file that was not read
 * @returns {{keys: {shown: string, line: number, aboutGuards: boolean}[],
 *   more: number}}  `aboutGuards`: a guard can be registered below that key
 */
export function duplicateKeys(text) {
	const out = { keys: [], more: 0 };
	if (text === undefined) return out;
	try {
		scanJson(text, (path, keyStart) => {
			if (out.keys.length === MAX_DUPLICATES) out.more++;
			else out.keys.push(describeDuplicate(text, path, keyStart));
		});
	} catch (e) {
		if (!(e instanceof ScanError)) throw e;
	}
	return out;
}

/** One line per doubled key, for doctor and update. */
export function duplicateLines(files) {
	return files.flatMap(({ rel, text }) => {
		const { keys, more } = duplicateKeys(text);
		return [
			...keys.map(
				(k) =>
					`${rel} ${duplicateReason(k)}: only the last one counts; merge the two by hand`,
			),
			...(more > 0 ? [`${rel}: and ${more} more keys like this`] : []),
		];
	});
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
		// Which of the two counts depends on the reader, so nothing is changed.
		const tree = scanJson(text, (path, keyStart) => {
			throw new ScanError(
				duplicateReason(describeDuplicate(text, path, keyStart)),
			);
		});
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

/** What to do about a settings file that readSettings() refused. */
export const fixByHand = ({ reason = "" }) =>
	reason.startsWith("is a symbolic link") || reason.startsWith("is not a reg")
		? "put a regular file there"
		: reason.startsWith("is larger")
			? "make it smaller by hand"
			: "correct it by hand";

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
 * @param {string|null} [opts.assume]  the text settings.json would have by now,
 *   when a dry run did not write it
 * @returns {{changes: object[], warnings: string[], error: string|null,
 *   legacyLeft: number, oldFiles: string[], notRunning: string[],
 *   saved: boolean, sessionHooks: boolean, auditWakes: boolean,
 *   scriptsUnused: boolean, planAvailable: boolean}}
 *   `error`: settings.json could not be read or written, and was left alone.
 *   `legacyLeft`: how many .sh registrations are (or would be) still there,
 *   settings.local.json included, and `oldFiles` the files that hold them.
 *   `notRunning`: what keeps the guards, or every hook, from running.
 */
export function updateHookWiring({
	root,
	backup,
	available,
	hooksReady = true,
	dryRun = false,
	assume = null,
}) {
	const out = {
		changes: [],
		warnings: [],
		error: null,
		legacyLeft: 0,
		oldFiles: [],
		notRunning: [],
		saved: false,
		sessionHooks: false,
		auditWakes: false,
		scriptsUnused: false,
		planAvailable: false,
	};
	const file =
		assume === null
			? readSettings(root, SETTINGS_REL)
			: { state: "ok", text: assume, settings: JSON.parse(assume) };
	if (file.state === "absent") return out;
	if (file.state === "error") {
		out.error = `${SETTINGS_REL} ${file.reason}: ${fixByHand(file)}, then run badi update again`;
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
		if (out.legacyLeft > 0) out.oldFiles.push(SETTINGS_REL);
		return out;
	}
	if (plan.error) {
		out.error = `${SETTINGS_REL} ${plan.error}: fix this, then run badi update again`;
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
		// With an error every old entry is still there, and for one reason: the
		// next update deals with them, so there is nothing to edit one by one.
		if (NOT_CHANGED[h.kind] && !out.error) {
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
	if (out.legacyLeft > 0) out.oldFiles.push(SETTINGS_REL);
	const dead = deadMatchers({ rel: SETTINGS_REL, settings: after });
	for (const d of out.error ? [] : dead) {
		out.warnings.push(
			`${d.at} has the matcher "${d.matcher}", which never matches; it was left as it is because not every hook behind it is a current one of badi: change it to "${d.use}" by hand`,
		);
	}

	// Somebody's own file: it is read, and never rewritten.
	const local = existsSync(root)
		? readSettings(root, LOCAL_SETTINGS_REL)
		: { state: "absent" };
	const byHand = "badi update does not rewrite that file: edit it by hand";
	if (local.state === "error") {
		out.warnings.push(`${LOCAL_SETTINGS_REL} ${local.reason}`);
	}
	out.warnings.push(
		...duplicateLines([
			// The error above has named it already.
			...(plan.error ? [] : [{ rel: SETTINGS_REL, text: file.text }]),
			{ rel: LOCAL_SETTINGS_REL, text: local.text },
		]),
	);
	let localLegacy = 0;
	for (const h of surveyHooks(local.settings)) {
		if (h.kind.startsWith("legacy")) localLegacy++;
		if (NOT_CHANGED[h.kind]) {
			out.warnings.push(
				`${LOCAL_SETTINGS_REL}: ${h.where} ${NOT_CHANGED[h.kind]} (${h.name}); ${byHand}`,
			);
		}
	}
	if (localLegacy > 0) out.oldFiles.push(LOCAL_SETTINGS_REL);
	for (const d of deadMatchers({ ...local, rel: LOCAL_SETTINGS_REL })) {
		out.warnings.push(
			`${d.at} has the matcher "${d.matcher}", which never matches; use "${d.use}"; ${byHand}`,
		);
	}
	out.legacyLeft += localLegacy;

	const files = [
		{ ...file, rel: SETTINGS_REL, settings: after },
		{ ...local, rel: LOCAL_SETTINGS_REL },
	];
	const off = switchedOffLines(files);
	// With an error the old entries are still to be converted: whoever added the
	// guards by hand now would have each of them twice after the next update.
	out.notRunning = [...off, ...(out.error ? [] : guardLines(files, root))];

	const made = (what, test) =>
		out.changes.some((c) => c.what === what && test(c));
	out.sessionHooks = off.length === 0 && made("matcher", () => true);
	out.auditWakes =
		made("matcher", (c) => c.from === "new") &&
		survey.some((h) => h.name === "dependency-audit");
	out.scriptsUnused =
		out.legacyLeft === 0 && made("command", (c) => c.from.endsWith(".sh"));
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
 * "warn", { detail } for a failure, or { status: "warn", detail }. `byHand` marks a
 * failure that badi update cannot do anything about.
 *
 * @param {string} root  the project directory
 * @returns {{label: string, fn: () => true | string | object}[]}
 */
export function wiringChecks(root) {
	const files = [SETTINGS_REL, LOCAL_SETTINGS_REL].map((rel) => ({
		rel,
		...readSettings(root, rel),
	}));
	const entries = files.flatMap(({ rel, settings }) =>
		surveyHooks(settings).map((h) => ({ ...h, rel, at: `${rel}: ${h.where}` })),
	);
	const unread = unreadLines(files);
	// A file that was not read may hold anything: that is no pass.
	const passUnlessUnread = () => (unread.length === 0 ? true : notKnown(files));
	// `badi update` changes settings.json only, and only what it knows. Asking
	// the rewrite itself keeps the advice below in step with what update does.
	const main = files[0];
	const plan = main.state === "ok" ? rewriteSettingsText(main.text) : null;
	const after = plan ? JSON.parse(plan.text) : null;
	const placeOf = (h) => `${h.event}/${h.group}/${h.index}`;
	const planned = new Map(surveyHooks(after).map((h) => [placeOf(h), h]));
	const plannedDead = new Set(
		deadMatchers({ rel: SETTINGS_REL, settings: after }).map((d) => d.index),
	);

	/** The advice for `list`: `solved` says whether update deals with an entry. */
	const advise = (list, solved, byHandLine, byUpdateLine = FIX) => {
		const left = list.filter((h) => h.rel !== SETTINGS_REL || !solved(h));
		const refused = left.filter((h) => plan?.error && h.rel === SETTINGS_REL);
		return {
			byHand: left.length === list.length,
			lines: [
				...(left.length < list.length ? [byUpdateLine] : []),
				...(refused.length > 0
					? [
							`fix: edit ${SETTINGS_REL} by hand: it ${plan.error}, and badi update does not change such a file; then run badi update`,
						]
					: []),
				...(left.length > refused.length ? [byHandLine] : []),
			],
		};
	};
	const BY_HAND =
		"fix: edit by hand what badi update does not change: entries in settings.local.json and commands in a form badi never wrote";
	const becomesCurrent = (h) => planned.get(placeOf(h))?.kind === "current";

	return [
		{
			label:
				"settings.json calls the current hook scripts, not the old .sh ones",
			fn: () => {
				const old = entries.filter((h) => h.kind.startsWith("legacy"));
				if (old.length > 0) {
					const { byHand, lines } = advise(old, becomesCurrent, BY_HAND);
					return {
						byHand,
						detail: [
							...old.map((h) => `${h.at} runs the old ${h.name}.sh`),
							...lines,
						],
					};
				}
				return passUnlessUnread();
			},
		},
		{
			label: "hook commands are project-root anchored",
			fn: () => {
				const relative = entries.filter((h) => isUnanchored(h.hook));
				if (relative.length === 0) {
					return main.state === "absent" && unread.length === 0
						? "warn"
						: passUnlessUnread();
				}
				return warnWith([
					...relative.map(
						(h) =>
							`${h.at} uses a relative path and fails when Claude Code starts in a subdirectory`,
					),
					...advise(relative, becomesCurrent, BY_HAND).lines,
				]);
			},
		},
		{
			label: "SessionStart matchers name real session sources",
			fn: () => {
				const dead = files.flatMap(deadMatchers);
				if (dead.length === 0) return passUnlessUnread();
				const solved = (d) => !plannedDead.has(d.index);
				return warnWith([
					...dead.map(
						(d) =>
							`${d.at} has the matcher "${d.matcher}", which never matches; use "${d.use}"`,
					),
					...advise(
						dead,
						solved,
						`fix: change the matcher by hand at ${dead
							.filter((d) => d.rel !== SETTINGS_REL || !solved(d))
							.map((d) => d.at)
							.join(
								", ",
							)}: badi update leaves a group that holds other hooks as well, and settings.local.json`,
						"fix: badi update  (changes the matcher where only badi hooks are behind it)",
					).lines,
				]);
			},
		},
		{
			label: "hook timeouts are in seconds",
			fn: () => {
				const old = entries.filter(
					(h) =>
						h.name !== null &&
						typeof h.hook.timeout === "number" &&
						h.hook.timeout >= LOOKS_LIKE_MS,
				);
				if (old.length === 0) return passUnlessUnread();
				return warnWith([
					...old.map(
						(h) =>
							`${h.at} (${h.name}) has a timeout of ${h.hook.timeout}; Claude Code reads that as seconds, not milliseconds`,
					),
					...advise(
						old,
						(h) => planned.get(placeOf(h))?.hook.timeout < LOOKS_LIKE_MS,
						`fix: change the timeout by hand; badi update keeps a value badi never shipped, and settings.local.json  (badi registers ${[
							...new Set(old.map((h) => h.name)),
						]
							.map((name) => `${name} with ${hookTimeout(name)}`)
							.join(", ")})`,
					).lines,
				]);
			},
		},
		{
			label: "guard-bash and branch-guard are registered for the Bash tool",
			fn: () => {
				const lines = guardLines(files, root);
				return lines.length === 0 ? true : warnWith(lines);
			},
		},
		{
			label: "hooks are not switched off (disableAllHooks)",
			fn: () => {
				const off = switchedOffLines(files);
				return off.length === 0 ? passUnlessUnread() : warnWith(off);
			},
		},
		{
			label: "no key appears twice in a settings file",
			fn: () => {
				const twice = duplicateLines(files);
				return twice.length === 0 ? passUnlessUnread() : warnWith(twice);
			},
		},
	];
}
