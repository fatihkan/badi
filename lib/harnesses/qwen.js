import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PKG_ROOT, TEMPLATE_DIR } from "../cli.js";
import {
	checkShippedHooks,
	chmodHookScripts,
	copyRecursive,
	hookBackup,
	isHookPath,
	isHookStampPath,
	stampInstalledHooks,
	updateHookScripts,
} from "../helpers.js";
import {
	duplicateLines,
	fixByHand,
	guardFindings,
	guardsUnclear,
	hookCommand,
	hookTimeout,
	isUnanchored,
	readSettings,
	SETTINGS_REL,
	surveyHooks,
	switchedOffLines,
	WEAK_GUARD_FIX,
} from "./_hook-wiring.js";
import { countOutdatedPrompts } from "./_outdated-prompts.js";
import { makeShippedFilter } from "./_shipped.js";
import {
	requireRealDirs,
	saveBeforeOverwrite,
	writeUnlessPresent,
} from "./_single-file.js";
import { ACTIVE_REL, narrowSkillGrants } from "./_skill-grants.js";

const QWEN_SETTINGS_REL = ".qwen/settings.json";
// At most this many lines about one file of the project.
const MAX_LINES = 10;

// Qwen Code adapter (v1.37+).
//
// Qwen Code cloned Claude Code's extension contract closely: it has real
// PreToolUse hooks that can DENY a tool call, subagents, per-file slash
// commands and a QWEN.md context file. That makes it the only non-Claude
// harness that can carry badi's safety layer, so this is a rich adapter
// (claude.js shape) rather than a buildSingleFileHarness() rules dump.
//
// Layout written:
//   .claude/           canonical badi assets + hook scripts + state (unchanged)
//   QWEN.md            project context (from CLAUDE.md)
//   .qwen/settings.json  hooks, matchers translated to Qwen tool ids
//   .qwen/agents/*.md    subagents, `tools:` translated
//   .qwen/commands/*.md  slash commands, `description:` frontmatter added
//
// The hook SCRIPTS are deliberately NOT forked: .claude/hooks/_util.mjs
// resolves the project root via `git rev-parse --show-toplevel` (falling back
// to cwd) and never reads $CLAUDE_PROJECT_DIR, so the same .mjs bodies run
// unmodified under Qwen. Only the wiring (paths + matchers) is translated.

/**
 * Claude Code tool id -> Qwen Code tool id.
 * Verified against Qwen Code 0.21.6's bundled docs (features/hooks.md +
 * tool-use-summaries.md). Unknown ids are passed through unchanged so a new
 * Claude tool never silently disappears from a matcher.
 */
export const TOOL_MAP = {
	Bash: "run_shell_command",
	Write: "write_file",
	Edit: "edit",
	NotebookEdit: "notebook_edit",
	Read: "read_file",
	Grep: "search_file_content",
	Glob: "glob",
	WebFetch: "web_fetch",
	WebSearch: "web_search",
	Task: "task",
	TodoWrite: "todo_write",
};

/**
 * SessionStart matcher values. Both Claude Code and Qwen Code use
 * startup|resume|clear|compact; badi historically shipped the invalid
 * "new"/"resumed", so translate those too rather than propagating a matcher
 * that silently matches nothing.
 */
export const SOURCE_MAP = {
	new: "startup",
	resumed: "resume",
	startup: "startup",
	resume: "resume",
	clear: "clear",
	compact: "compact",
};

/**
 * Translate a PreToolUse/PostToolUse matcher ("Write|Edit|NotebookEdit") into
 * Qwen tool ids ("write_file|edit|notebook_edit"). Matchers are regex on both
 * sides, so alternation survives the mapping.
 *
 * Pure + exported for testing.
 */
export function mapToolMatcher(matcher) {
	if (typeof matcher !== "string" || matcher === "" || matcher === "*") {
		return matcher;
	}
	return matcher
		.split("|")
		.map((raw) => {
			const id = raw.trim();
			return TOOL_MAP[id] ?? id;
		})
		.join("|");
}

/**
 * A hook timeout for Qwen Code. Claude Code reads the field in seconds. Qwen
 * Code used to read milliseconds, and since it switched to seconds it still
 * takes 1000 and more as milliseconds (docs/users/features/hooks.md). So only
 * milliseconds mean the same to every version; "30" would give an older one a
 * guard that is cancelled after 30 ms, and a cancelled guard blocks nothing.
 */
const qwenTimeout = (timeout) => (timeout < 1000 ? timeout * 1000 : timeout);

/**
 * Translate one settings.json hook block for Qwen Code:
 *   - PreToolUse/PostToolUse/PostToolUseFailure matchers -> Qwen tool ids
 *   - SessionStart matchers -> valid source values
 *   - $CLAUDE_PROJECT_DIR -> $QWEN_PROJECT_DIR in every hook command
 *   - timeouts -> milliseconds, see qwenTimeout()
 * Events Qwen does not implement are dropped (reported by the caller).
 *
 * Pure + exported for testing.
 *
 * @param {object} settings parsed .claude/settings.json
 * @returns {{hooks: object, dropped: string[]}}
 */
export function translateSettings(settings) {
	const TOOL_EVENTS = new Set([
		"PreToolUse",
		"PostToolUse",
		"PostToolUseFailure",
	]);
	// Events Qwen Code 0.21.6 implements (features/hooks.md "Hook Events").
	const SUPPORTED = new Set([
		"PreToolUse",
		"PostToolUse",
		"PostToolUseFailure",
		"UserPromptSubmit",
		"SessionStart",
		"SessionEnd",
		"Stop",
		"SubagentStop",
		"PreCompact",
		"Notification",
	]);

	const src = settings?.hooks;
	const hooks = {};
	const dropped = [];
	if (!src || typeof src !== "object") return { hooks, dropped };

	for (const [event, entries] of Object.entries(src)) {
		if (!SUPPORTED.has(event)) {
			dropped.push(event);
			continue;
		}
		if (!Array.isArray(entries)) continue;
		hooks[event] = entries.map((entry) => {
			let matcher = entry?.matcher;
			if (TOOL_EVENTS.has(event)) {
				matcher = mapToolMatcher(matcher);
			} else if (event === "SessionStart" && typeof matcher === "string") {
				matcher = SOURCE_MAP[matcher] ?? matcher;
			}
			const inner = (entry?.hooks ?? []).map((h) => ({
				...h,
				...(typeof h?.timeout === "number"
					? { timeout: qwenTimeout(h.timeout) }
					: {}),
				...(typeof h?.command === "string"
					? {
							command: h.command
								.replaceAll("${CLAUDE_PROJECT_DIR", "${QWEN_PROJECT_DIR")
								.replaceAll("$CLAUDE_PROJECT_DIR", "$QWEN_PROJECT_DIR"),
						}
					: {}),
			}));
			return { ...entry, matcher, hooks: inner };
		});
	}
	return { hooks, dropped };
}

/**
 * Translate an agent's `tools:` frontmatter list to Qwen tool ids.
 * badi agents declare e.g. `tools: [Read, Grep, Glob, Bash]`.
 *
 * Pure + exported for testing.
 */
export function translateAgent(content) {
	return content.replace(
		/^(tools:\s*\[)([^\]]*)(\])/m,
		(_m, open, body, close) => {
			const mapped = body
				.split(",")
				.map((t) => {
					const id = t.trim();
					if (!id) return null;
					return TOOL_MAP[id] ?? id;
				})
				.filter(Boolean)
				.join(", ");
			return `${open}${mapped}${close}`;
		},
	);
}

/**
 * badi command files carry their description on line 1 as plain prose (that
 * line is mirrored in command-index.md, so it is never rewritten). Qwen reads
 * a `description:` from YAML frontmatter, so prepend one without touching the
 * body.
 *
 * Pure + exported for testing.
 */
export function commandToQwen(content) {
	if (content.startsWith("---")) return content; // already has frontmatter
	const firstLine = content.split("\n", 1)[0].trim();
	const desc = firstLine.replace(/"/g, '\\"');
	return `---\ndescription: "${desc}"\n---\n\n${content}`;
}

// Qwen Code ships built-in slash commands; a badi command of the same name
// would be shadowed. Rename the known collisions on the way out.
const COMMAND_RENAMES = { clear: "badi-clear", memory: "badi-memory" };

/**
 * What .qwen/settings.json is written with, or null when the source is absent.
 * Throws when it is not valid JSON.
 */
function qwenSettingsText(src) {
	const file = join(src, "settings.json");
	if (!existsSync(file)) return null;
	const { hooks } = translateSettings(JSON.parse(readFileSync(file, "utf-8")));
	return `${JSON.stringify({ hooks }, null, 2)}\n`;
}

/** The agents and slash commands an install writes, translated. */
function promptFiles(src) {
	const read = (dir) =>
		existsSync(join(src, dir))
			? readdirSync(join(src, dir))
					.filter((f) => f.endsWith(".md"))
					.map((f) => [f, readFileSync(join(src, dir, f), "utf-8")])
			: [];
	return [
		...read("agents").map(([f, body]) => ({
			kind: "agents",
			name: f,
			rel: `.qwen/agents/${f}`,
			text: translateAgent(body),
		})),
		...read("commands").map(([f, body]) => {
			const stem = f.slice(0, -3);
			return {
				kind: "commands",
				name: f,
				rel: `.qwen/commands/${COMMAND_RENAMES[stem] ?? stem}.md`,
				text: commandToQwen(body),
			};
		}),
	];
}

function writeQwenTree({ target, src, settings, force, dryRun, result }) {
	const put = (rel, body) => {
		const opts = { force, dryRun, result };
		if (writeUnlessPresent(target, rel, body, opts) === "added") {
			result.created++;
		}
	};

	// 1. QWEN.md — project context, from the canonical CLAUDE.md.
	const srcCtx = resolve(PKG_ROOT, "CLAUDE.md");
	if (existsSync(srcCtx)) {
		put("QWEN.md", readFileSync(srcCtx, "utf-8"));
	}

	// 2. .qwen/settings.json — hooks with translated matchers + paths.
	if (settings !== null) put(QWEN_SETTINGS_REL, settings);

	// 3. .qwen/agents/*.md — subagents with translated tool lists.
	// 4. .qwen/commands/*.md — slash commands with description frontmatter.
	for (const { rel, text } of promptFiles(src)) put(rel, text);
}

function run({ target, src, force, dryRun, updateMode }) {
	const destClaude = join(target, ".claude");
	requireRealDirs(target, [".qwen/agents", ".qwen/commands"]);
	// badi's canonical assets (hook scripts, skills vault, state) stay in
	// .claude/ — the hook bodies resolve paths from the git root, not from an
	// env var, so they run unmodified under Qwen.
	// Only what the npm tarball ships: a source checkout's .claude/ also holds
	// the checkout's own logs, backups, memory and local settings.
	const isShipped = makeShippedFilter();
	const backup = hookBackup(destClaude);
	const skippedComponents = [];
	let settings = null;
	try {
		settings = qwenSettingsText(src);
	} catch {
		skippedComponents.push({
			component: "hooks",
			reason: "source .claude/settings.json is not valid JSON",
		});
	}
	const { result, saved } = saveBeforeOverwrite({
		target,
		backup,
		dryRun,
		files:
			updateMode && force
				? [
						{ rel: SETTINGS_REL, by: join(src, "settings.json") },
						...(settings === null
							? []
							: [
									{
										rel: QWEN_SETTINGS_REL,
										name: "qwen-settings.json",
										text: settings,
									},
								]),
						{ rel: "QWEN.md", by: resolve(PKG_ROOT, "CLAUDE.md") },
					]
				: [],
		overwrite: () =>
			copyRecursive(src, destClaude, {
				force,
				dryRun,
				// On update the hook scripts are refreshed below as one unit, with a
				// backup, instead of being skipped when they exist. A hook version
				// stamp lying in the package source says nothing about the project.
				exclude: (relativePath) =>
					!isShipped(relativePath) ||
					isHookStampPath(relativePath) ||
					(updateMode && isHookPath(relativePath)),
				alsoCheck: (relativePath) =>
					isHookPath(relativePath) && isShipped(relativePath),
				...(updateMode ? { updateMode: !force } : {}),
			}),
	});
	result.saved = saved;
	result.files = [];
	result.skippedComponents = skippedComponents;
	if (updateMode) {
		// The same copies as under Claude Code, which reads them from there.
		result.skillGrants = narrowSkillGrants({
			root: target,
			src,
			dirs: force ? [ACTIVE_REL] : undefined,
			dryRun,
		});
		updateHookScripts(result, {
			src,
			destClaude,
			isShipped,
			force,
			dryRun,
			backup,
		});
		result.backupDir =
			saved.length > 0 || result.hooks.backupDir ? backup.dir : null;
		if (!dryRun) result.hooks.prunedBackups.push(...backup.prune());
	} else if (!dryRun) {
		// Record which badi wrote the hook scripts, so that an older one
		// does not later put its set over them.
		stampInstalledHooks({ src, destClaude, isShipped, force });
	}
	writeQwenTree({ target, src, settings, force, dryRun, result });
	if (!dryRun) chmodHookScripts(destClaude);
	// A dry run did not write the file that --force replaces.
	if (updateMode && !(dryRun && force)) {
		const file = qwenSettings(target);
		result.notRunning = [
			...switchedOffLines([file]),
			...guardLines(target, file),
		];
		result.warnings = duplicateLines([file]);
		result.outdatedPrompts = countOutdatedPrompts(target, promptFiles(src));
	}
	return result;
}

/** .qwen/settings.json as readSettings() returns it, with its name. */
const qwenSettings = (target) => ({
	rel: QWEN_SETTINGS_REL,
	...(existsSync(target)
		? readSettings(target, QWEN_SETTINGS_REL)
		: { state: "absent" }),
});

/**
 * How Qwen Code switches a single hook off, by the hook documentation in
 * @qwen-code/qwen-code 0.31.1 ("Disabling individual hooks"): "enabled": false
 * in the entry, or its name or key in the list hooks.disabled. A key ends in a
 * hash that the documentation does not define, so a key for the same event and
 * matcher can only be reported as a possible hit.
 */
function disabledByQwen({ event, matcher, hook }, settings) {
	if (hook.enabled === false) {
		return '"enabled": false switches it off';
	}
	const list = settings.hooks.disabled;
	if (!Array.isArray(list)) return null;
	if (typeof hook.name === "string" && list.includes(hook.name)) {
		return "the list hooks.disabled names it";
	}
	const key = `v1:${event}:${matcher || "*"}:`;
	return typeof hook.name !== "string" &&
		list.some((entry) => typeof entry === "string" && entry.startsWith(key))
		? "the list hooks.disabled holds a key for this event and matcher, which may be this entry (/hooks in Qwen Code shows the keys)"
		: null;
}

/** What is wrong with the guards in .qwen/settings.json, one line each. */
function guardLines(target, file) {
	if (file.state === "absent") return [];
	if (file.state === "error") {
		return [
			`${QWEN_SETTINGS_REL} ${file.reason}, so it is not known whether the guards are registered: ${fixByHand(file)}`,
		];
	}
	const { weak, unregistered } = guardFindings([file], {
		tool: TOOL_MAP.Bash,
		variable: "QWEN_PROJECT_DIR",
		root: target,
		disabledBy: disabledByQwen,
	});
	const weakLines = [...weak, ...(weak.length > 0 ? [WEAK_GUARD_FIX] : [])];
	const unclear =
		unregistered.length > 0 ? guardsUnclear(unregistered, [file]) : null;
	if (unclear) return [...weakLines, ...unclear];
	return [
		...weakLines,
		...(unregistered.length > 0
			? [
					`${QWEN_SETTINGS_REL} does not register ${unregistered.join(" or ")} for ${TOOL_MAP.Bash}, so the scripts in .claude/hooks do not run for shell commands`,
					`badi does not merge into an existing ${QWEN_SETTINGS_REL}; add this under hooks.PreToolUse:`,
					...guardBlock(unregistered).split("\n"),
				]
			: []),
	];
}

// The registration to add by hand, in the form init writes it.
function guardBlock(names) {
	const { hooks } = translateSettings({
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: names.map((name) => ({
						type: "command",
						command: hookCommand(name),
						timeout: hookTimeout(name),
					})),
				},
			],
		},
	});
	return JSON.stringify(hooks.PreToolUse[0], null, 2);
}

export default {
	id: "qwen",
	name: "Qwen Code",
	supports: {
		rules: true,
		commands: true,
		mcp: true,
		subagents: true,
		hooks: true,
		skills: false,
	},

	detect(target) {
		return (
			existsSync(join(target, ".qwen")) || existsSync(join(target, "QWEN.md"))
		);
	},

	install({ target, src, force = false, dryRun = false }) {
		return run({ target, src, force, dryRun, updateMode: false });
	},

	update({ target, src, force = false, dryRun = false }) {
		return run({ target, src, force, dryRun, updateMode: true });
	},

	doctor({ target, src = TEMPLATE_DIR }) {
		const checks = [];
		let pass = 0;
		let warn = 0;
		let fail = 0;
		// fn returns true (pass), "warn", or anything else (fail). A failing
		// check may return { detail: string[] } to say what is wrong, and
		// newerBadi when the fix is to upgrade badi to that version.
		const check = (label, fn) => {
			try {
				const r = fn();
				const status =
					r === true
						? "pass"
						: r === "warn" || r?.status === "warn"
							? "warn"
							: "fail";
				const detail = Array.isArray(r?.detail) ? { detail: r.detail } : {};
				const newer = r?.newerBadi ? { newerBadi: r.newerBadi } : {};
				const byHand = r?.byHand ? { byHand: true } : {};
				checks.push({ label, status, ...detail, ...newer, ...byHand });
				if (status === "pass") pass++;
				else if (status === "warn") warn++;
				else fail++;
			} catch (e) {
				checks.push({ label: `${label} (${e.message})`, status: "fail" });
				fail++;
			}
		};

		const qwenDir = join(target, ".qwen");
		const file = qwenSettings(target);
		check("QWEN.md exists", () => existsSync(join(target, "QWEN.md")));
		check(".qwen/ directory exists", () => existsSync(qwenDir));
		check(".qwen/settings.json is valid JSON", () => {
			if (file.state === "absent") return "warn";
			if (file.state === "ok") return true;
			return {
				// A link or a large file may still hold what Qwen Code accepts.
				status: /JSON/.test(file.reason) ? "fail" : "warn",
				byHand: true,
				detail: [
					`${QWEN_SETTINGS_REL} ${file.reason}`,
					`fix: ${fixByHand(file)}; badi update does not change such a file`,
				],
			};
		});
		check("hook commands are project-root anchored", () => {
			if (file.state !== "ok") return "warn";
			const bad = surveyHooks(file.settings).filter((h) =>
				isUnanchored(h.hook, { anchor: /QWEN_PROJECT_DIR/, dir: "hooks/" }),
			);
			if (bad.length === 0) return true;
			return {
				status: "warn",
				detail: [
					...bad
						.slice(0, MAX_LINES)
						.map(
							(h) =>
								`${QWEN_SETTINGS_REL}: ${h.where} uses a relative path and fails when Qwen Code starts in a subdirectory`,
						),
					...(bad.length > MAX_LINES
						? [`and ${bad.length - MAX_LINES} more like these`]
						: []),
					'fix: start the path with "$QWEN_PROJECT_DIR/" by hand; badi update does not change this file',
				],
			};
		});
		// The two checks around this one pass on a settings file without hooks,
		// which is what a project had before badi was added to it.
		check(
			"guard-bash and branch-guard are registered for the shell tool",
			() => {
				if (file.state === "absent") return "warn";
				const detail = guardLines(target, file);
				return detail.length === 0 ? true : { status: "warn", detail };
			},
		);
		check("hooks are not switched off (disableAllHooks)", () => {
			if (file.state === "error") return "warn"; // named above
			const detail = switchedOffLines([file]);
			return detail.length === 0 ? true : { status: "warn", detail };
		});
		check("no key appears twice in .qwen/settings.json", () => {
			if (file.state === "error") return "warn"; // named above
			const detail = duplicateLines([file]);
			return detail.length === 0 ? true : { status: "warn", detail };
		});
		check("hook matchers use Qwen tool ids", () => {
			const p = join(qwenDir, "settings.json");
			if (!existsSync(p)) return "warn";
			let s;
			try {
				s = JSON.parse(readFileSync(p, "utf-8"));
			} catch {
				return "warn";
			}
			// A Claude-style matcher here means the guard fires on nothing.
			const claudeIds = Object.keys(TOOL_MAP);
			for (const ev of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
				for (const entry of s?.hooks?.[ev] ?? []) {
					const m = entry?.matcher;
					if (typeof m !== "string") continue;
					for (const part of m.split("|")) {
						if (claudeIds.includes(part.trim())) return "fail";
					}
				}
			}
			return true;
		});
		check("hook scripts present (.claude/hooks/)", () =>
			existsSync(join(target, ".claude", "hooks")),
		);
		// Qwen runs the same .claude/hooks scripts, so a stale copy leaves a
		// fix in the package just as inert here.
		check("hook scripts match the installed badi", () =>
			checkShippedHooks(src, join(target, ".claude"), makeShippedFilter()),
		);
		check(".qwen/agents/ populated", () => {
			const p = join(qwenDir, "agents");
			if (!existsSync(p)) return "warn";
			return readdirSync(p).filter((f) => f.endsWith(".md")).length > 0
				? true
				: "warn";
		});
		check(".qwen/commands/ populated", () => {
			const p = join(qwenDir, "commands");
			if (!existsSync(p)) return "warn";
			return readdirSync(p).filter((f) => f.endsWith(".md")).length > 0
				? true
				: "warn";
		});

		return {
			pass,
			warn,
			fail,
			checks,
			outdatedPrompts: countOutdatedPrompts(target, promptFiles(src)),
		};
	},
};
