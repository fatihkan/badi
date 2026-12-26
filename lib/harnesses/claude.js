import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chalk, PKG_ROOT, TEMPLATE_DIR } from "../cli.js";
import {
	checkShippedHooks,
	chmodHookScripts,
	compareShippedHooks,
	copyRecursive,
	hookBackup,
	isHookPath,
	isHookStampPath,
	stampInstalledHooks,
	updateHookScripts,
} from "../helpers.js";
import {
	copyIntoProject,
	listProjectDir,
	ProjectFsError,
} from "../project-fs.js";
import { detectClaudeCode, unclearClaudeCode } from "./_claude-code.js";
import {
	fixByHand,
	isUnanchored,
	readSettings,
	SETTINGS_REL,
	surveyHooks,
	updateHookWiring,
	wiringChecks,
} from "./_hook-wiring.js";
import { countOutdatedPrompts } from "./_outdated-prompts.js";
import { makeShippedFilter } from "./_shipped.js";
import {
	copyUnlessPresent,
	entryAt,
	saveBeforeOverwrite,
} from "./_single-file.js";
import {
	ACTIVE_REL,
	checkSkillGrants,
	narrowSkillGrants,
	VAULT_REL,
} from "./_skill-grants.js";

const USER_CUSTOMIZABLE = [
	"memory.md",
	"knowledge-base.md",
	"knowledge-nominations.md",
	"workspace/",
	"plugins/",
	"logs/",
	"backups/",
	"agent-memory/",
	"skills/", // v1.17+ opt-in: user selection, preserved during update
];

function isUserFile(relativePath) {
	return USER_CUSTOMIZABLE.some(
		(p) => relativePath === p || relativePath.startsWith(p),
	);
}

/**
 * Find hook commands that reference `.claude/hooks/` with a relative path.
 *
 * Relative commands (`node .claude/hooks/X.mjs`) resolve against the launch
 * cwd, so launching Claude from a SUBDIRECTORY of a badi project breaks every
 * hook with MODULE_NOT_FOUND. Commands anchored to `$CLAUDE_PROJECT_DIR` (local
 * install) or `$CLAUDE_PLUGIN_ROOT` (plugin variant) resolve regardless of cwd.
 *
 * Pure + exported for testing.
 *
 * @param {object} settings  parsed settings.json
 * @returns {string[]}  the offending command strings (empty = all anchored)
 */
export function findRelativeHookCommands(settings) {
	return surveyHooks(settings)
		.filter((h) => typeof h.hook.command === "string" && isUnanchored(h.hook))
		.map((h) => h.hook.command);
}

/**
 * Extract the hook script filenames wired in a settings.json (e.g.
 * "guard-bash.mjs"). Lets `doctor` derive which hooks to verify from the
 * actually-wired set instead of a hardcoded list that has to be hand-bumped
 * every time a hook is added or removed.
 *
 * Pure + exported for testing.
 *
 * @param {object} settings  parsed settings.json
 * @returns {string[]}  unique hook filenames referenced by hook commands
 */
export function hookFilesFromSettings(settings) {
	const hookGroups = settings?.hooks;
	if (!hookGroups || typeof hookGroups !== "object") return [];
	const files = new Set();
	for (const entries of Object.values(hookGroups)) {
		if (!Array.isArray(entries)) continue;
		for (const entry of entries) {
			for (const h of entry?.hooks ?? []) {
				if (typeof h?.command !== "string") continue;
				const m = h.command.match(/\.claude\/hooks\/([\w.-]+\.mjs)/);
				if (m) files.add(m[1]);
			}
		}
	}
	return [...files];
}

// The tool-name vocabulary a PreToolUse/PostToolUse matcher may reference.
// A matcher naming anything else fires on nothing — a hook that is present but
// dead, the same silent-outage class as an invalid SessionStart source. Kept in
// sync with lib/harnesses/qwen.js TOOL_MAP's Claude-side keys.
const CLAUDE_TOOLS = new Set([
	"Bash",
	"Write",
	"Edit",
	"MultiEdit",
	"NotebookEdit",
	"Read",
	"Grep",
	"Glob",
	"LS",
	"WebFetch",
	"WebSearch",
	"Task",
	"TodoWrite",
]);

/**
 * Find PreToolUse/PostToolUse/PostToolUseFailure matchers that reference a tool
 * name outside CLAUDE_TOOLS. Such a matcher is wired but can never fire — the
 * hook is "present but dead," distinct from a missing hook file. Empty and "*"
 * matchers (match-all) are always live. Pure + exported for testing.
 *
 * @param {object} settings  parsed settings.json
 * @returns {string[]}  the offending "event: matcher" strings (empty = all live)
 */
export function deadToolMatchers(settings) {
	const out = [];
	const events = ["PreToolUse", "PostToolUse", "PostToolUseFailure"];
	for (const event of events) {
		const entries = settings?.hooks?.[event];
		if (!Array.isArray(entries)) continue;
		for (const entry of entries) {
			const matcher = entry?.matcher;
			if (typeof matcher !== "string" || matcher === "" || matcher === "*") {
				continue;
			}
			for (const part of matcher.split("|")) {
				const tool = part.trim();
				if (tool && !CLAUDE_TOOLS.has(tool)) {
					out.push(`${event}: ${matcher}`);
					break;
				}
			}
		}
	}
	return out;
}

// Seed files are written from clean English templates (lib/seed/) on a fresh
// install, NOT copied from the package's .claude/ (which holds badi's own
// development memory). They are never overwritten once they exist — the
// user's working data is preserved across updates.
const SEED_FILES = [
	"memory.md",
	"knowledge-base.md",
	"knowledge-nominations.md",
	"workspace/TaskBoard.md",
];

function isSeedFile(relativePath) {
	return SEED_FILES.includes(relativePath);
}

// Never copied from the package's .claude/: seed files (written from the clean
// templates instead) and anything the npm tarball would not ship — in a source
// checkout that is the checkout's own logs, backups, agent memory, workspace
// notes and local settings. Nor is a hook version stamp: one lying in the
// package source says nothing about the project.
function makeExclude(isShipped = makeShippedFilter()) {
	return (relativePath) =>
		isSeedFile(relativePath) ||
		!isShipped(relativePath) ||
		isHookStampPath(relativePath);
}

// The project's own data directories may be links (a workspace shared between
// projects, or one planted in the repository). No seed is written through one;
// the rest of the install goes on.
function seedUserFiles(target, dryRun) {
	const seedDir = resolve(PKG_ROOT, "lib", "seed");
	let seeded = 0;
	for (const rel of SEED_FILES) {
		const srcSeed = join(seedDir, rel);
		if (!existsSync(srcSeed)) continue;
		const dest = `.claude/${rel}`;
		try {
			// preserve user data, never overwrite; a link counts as present
			if (entryAt(target, dest) !== null) continue;
			if (!dryRun) {
				copyIntoProject(target, dest, srcSeed, { ifExists: "refuse" });
			}
			seeded++;
		} catch (e) {
			if (!(e instanceof ProjectFsError)) throw e;
			console.log(
				`  ${chalk.yellow("!!")} ${dest} was not created: ${e.message}`,
			);
		}
	}
	return seeded;
}

function installClaudeMd(target, force, dryRun, result) {
	const srcClaudeMd = resolve(PKG_ROOT, "CLAUDE.md");
	if (!existsSync(srcClaudeMd)) return;
	const status = copyUnlessPresent(target, "CLAUDE.md", srcClaudeMd, {
		force,
		dryRun,
		result,
	});
	if (status !== "skipped") result.files.push({ path: "CLAUDE.md", status });
}

// The vault is where `badi commands` takes the active ones from, so an old copy
// there counts as well.
const PROMPT_DIRS = [
	["commands", "commands"],
	["commands", "commands-vault"],
	["agents", "agents"],
];

function outdatedPromptsOf(target, src) {
	const files = PROMPT_DIRS.flatMap(([kind, dir]) =>
		existsSync(join(src, dir))
			? readdirSync(join(src, dir))
					.filter((name) => name.endsWith(".md"))
					.map((name) => ({
						kind,
						name,
						rel: `.claude/${dir}/${name}`,
						from: join(src, dir, name),
					}))
			: [],
	);
	return countOutdatedPrompts(target, files);
}

export default {
	id: "claude",
	name: "Claude Code",
	supports: {
		rules: true,
		commands: true,
		mcp: true,
		subagents: true,
		hooks: true,
		skills: true,
	},

	detect: detectClaudeCode,
	/** Why detect() may be wrong when it says no; lines to print, or none. */
	unclear: unclearClaudeCode,

	install({ target, src, force = false, dryRun = false }) {
		const destClaude = join(target, ".claude");
		const isShipped = makeShippedFilter();
		const result = copyRecursive(src, destClaude, {
			force,
			dryRun,
			exclude: makeExclude(isShipped),
		});
		result.copied += seedUserFiles(target, dryRun);
		result.files = [];
		installClaudeMd(target, force, dryRun, result);
		if (!dryRun) {
			chmodHookScripts(destClaude);
			// Record which badi wrote the hook scripts, so that an older one
			// does not later put its set over them.
			stampInstalledHooks({ src, destClaude, isShipped, force });
		}
		result.skippedComponents = [];
		return result;
	},

	update({ target, src, force = false, dryRun = false }) {
		const destClaude = join(target, ".claude");
		const isShipped = makeShippedFilter();
		const exclude = makeExclude(isShipped);
		// One backup directory for everything this update replaces.
		const backup = hookBackup(destClaude);
		const { result, saved } = saveBeforeOverwrite({
			target,
			backup,
			dryRun,
			files: force
				? [
						{ rel: SETTINGS_REL, by: join(src, "settings.json") },
						{ rel: "CLAUDE.md", by: resolve(PKG_ROOT, "CLAUDE.md") },
					]
				: [],
			overwrite: () =>
				copyRecursive(src, destClaude, {
					dryRun,
					updateMode: !force,
					force,
					userCustomizable: isUserFile,
					// Hook scripts are badi's code: they are refreshed below as one
					// unit, with a backup, instead of being skipped when they exist.
					exclude: (relativePath) =>
						exclude(relativePath) || isHookPath(relativePath),
					alsoCheck: (relativePath) =>
						isHookPath(relativePath) && !exclude(relativePath),
				}),
		});
		result.saved = saved;
		// Existing copies keep the tools an older badi pre-approved in them. With
		// --force the vault has just been replaced, the activated copies have not.
		result.skillGrants = narrowSkillGrants({
			root: target,
			src,
			dirs: force ? [ACTIVE_REL] : undefined,
			dryRun,
		});
		result.copied += seedUserFiles(target, dryRun);
		result.files = [];
		installClaudeMd(target, force, dryRun, result);
		updateHookScripts(result, {
			src,
			destClaude,
			isShipped,
			force,
			dryRun,
			backup,
		});
		// The scripts being current is worth nothing while settings.json calls
		// the ones badi shipped years ago.
		const inPlace = new Set(
			compareShippedHooks(src, destClaude, isShipped)
				.filter((h) => dryRun || h.state === "current")
				.map((h) => h.file),
		);
		// A missing file has just been added, and with --force a regular one
		// replaced as a whole; a dry run only announces either.
		const present = entryAt(target, SETTINGS_REL);
		const shipped = join(src, "settings.json");
		const announced =
			dryRun &&
			(present === null || (force && present === "file")) &&
			existsSync(shipped);
		result.wiring = updateHookWiring({
			root: target,
			backup,
			available: (name) => inPlace.has(`hooks/${name}.mjs`),
			hooksReady: !result.hooks.error,
			dryRun,
			assume: announced ? readFileSync(shipped, "utf-8") : null,
		});
		result.backupDir =
			saved.length > 0 ||
			result.hooks.backupDir ||
			result.wiring.saved ||
			(dryRun && result.wiring.changes.length > 0)
				? backup.dir
				: null;
		if (!dryRun) {
			result.hooks.prunedBackups.push(...backup.prune());
			chmodHookScripts(destClaude);
		}
		// A dry run with --force has not replaced them yet.
		if (!(dryRun && force)) {
			result.outdatedPrompts = outdatedPromptsOf(target, src);
		}
		result.skippedComponents = [];
		return result;
	},

	doctor({ target, src = TEMPLATE_DIR }) {
		const claudeDir = join(target, ".claude");
		const checks = [];
		let pass = 0;
		let warn = 0;
		let fail = 0;

		// fn returns true (pass), "warn", or anything else (fail). A failing
		// check may return { detail: string[] } to say what is wrong, and
		// newerBadi when the fix is to upgrade badi to that version, or byHand
		// when badi update cannot help. With status "warn" or "pass" the same
		// object is a warning, or a pass with something to add.
		const run = (label, fn) => {
			try {
				const r = fn();
				const status =
					r === true || r?.status === "pass"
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

		run(".claude/ directory exists", () => existsSync(claudeDir));
		run("settings.json is valid JSON", () => {
			const file = readSettings(target, SETTINGS_REL);
			if (file.state === "ok") return true;
			return file.state === "error"
				? {
						byHand: true,
						detail: [
							`${SETTINGS_REL} ${file.reason}`,
							`fix: ${fixByHand(file)}; badi update does not change such a file`,
						],
					}
				: false;
		});
		// Whether the hooks are registered so that they run at all.
		for (const check of wiringChecks(target)) run(check.label, check.fn);
		run("hook matchers name live tools (not present-but-dead)", () => {
			// A PreToolUse/PostToolUse matcher naming a tool that doesn't exist
			// fires on nothing — the hook is wired but dead. Distinct from a
			// missing hook file (checked below), which is why it's its own check.
			const p = join(claudeDir, "settings.json");
			if (!existsSync(p)) return "warn";
			let settings;
			try {
				settings = JSON.parse(readFileSync(p, "utf-8"));
			} catch {
				return "warn"; // invalid-JSON already failed above
			}
			return deadToolMatchers(settings).length === 0 ? true : "warn";
		});

		// Expected hooks are DERIVED from the wired settings.json (so adding or
		// removing a hook there no longer requires hand-editing a list here — the
		// 52->53 hand-bump pain), plus skill-router.mjs which ships but is only
		// wired on demand by `badi skills auto on`. Falls back to a known set if
		// settings.json is missing/invalid so doctor still checks something.
		let hooks;
		try {
			const sp = join(claudeDir, "settings.json");
			const wired = existsSync(sp)
				? hookFilesFromSettings(JSON.parse(readFileSync(sp, "utf-8")))
				: [];
			hooks = [...new Set([...wired, "skill-router.mjs"])].sort();
		} catch {
			hooks = ["skill-router.mjs"]; // invalid-JSON already failed above
		}
		for (const h of hooks) {
			run(`Hook: ${h}`, () => {
				const p = join(claudeDir, "hooks", h);
				return existsSync(p);
			});
		}
		// Presence is not enough: a project keeps the hook scripts it was
		// installed with, so a fix in the package is inert until they match.
		run("Hook scripts match the installed badi", () =>
			checkShippedHooks(src, claudeDir, makeShippedFilter()),
		);

		const agents = [
			"archaeologist",
			"auditor",
			"coach",
			"debt-collector",
			"error-whisperer",
			"onboarding-sherpa",
			"pr-ghostwriter",
			"rubber-duck",
			"unsticker",
			"yak-shave-detector",
			"security-scanner",
			"performance-profiler",
			"test-strategist",
			"api-designer",
			"migration-pilot",
			"code-generator",
			"refactoring-advisor",
			"architecture-advisor",
			"content-creator",
			"visual-director",
			"project-architect",
			"tasarim-kurator",
			"product-strategist",
			"engineering-manager",
			"release-manager",
			"qa-lead",
			"ads-strategist",
			"market-researcher",
			"seo-strategist",
			"data-analyst",
		];
		for (const a of agents) {
			run(`Agent: ${a}.md`, () => {
				const p = join(claudeDir, "agents", `${a}.md`);
				if (!existsSync(p)) return false;
				const content = readFileSync(p, "utf-8");
				if (!content.startsWith("---")) return "warn";
				return true;
			});
		}

		run("memory.md size limit (<=100 lines)", () => {
			const p = join(claudeDir, "memory.md");
			if (!existsSync(p)) return "warn";
			return readFileSync(p, "utf-8").split("\n").length <= 100 ? true : "warn";
		});
		run("knowledge-base.md size limit (<=200 lines)", () => {
			const p = join(claudeDir, "knowledge-base.md");
			if (!existsSync(p)) return "warn";
			return readFileSync(p, "utf-8").split("\n").length <= 200 ? true : "warn";
		});
		run("CLAUDE.md exists", () => existsSync(join(target, "CLAUDE.md")));
		run("command-index.md exists", () =>
			existsSync(join(claudeDir, "command-index.md")),
		);
		run("Skill vault exists", () => {
			// v1.17+ opt-in: the vault holds all skills; the user picks the active directory
			let entries;
			try {
				entries = listProjectDir(target, VAULT_REL);
			} catch (e) {
				return { status: "warn", detail: [e.message] };
			}
			if (entries === null) return false;
			const skills = entries.filter((e) => e.type === "dir");
			return skills.length >= 16 ? true : "warn";
		});
		run("Active skill directory structure", () => {
			// v1.17+ opt-in: 0 active is normal (the user selects via 'badi skills add')
			const skillsDir = join(claudeDir, "skills");
			return existsSync(skillsDir) ? true : "warn";
		});
		run("Active skills hold no broad tool grants", () =>
			checkSkillGrants(target),
		);

		return {
			pass,
			warn,
			fail,
			checks,
			outdatedPrompts: outdatedPromptsOf(target, src),
		};
	},
};
