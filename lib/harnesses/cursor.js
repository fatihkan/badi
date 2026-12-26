import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PKG_ROOT, TEMPLATE_DIR } from "../cli.js";
import { projectDir } from "../project-fs.js";
import { countOutdatedPrompts } from "./_outdated-prompts.js";
import {
	checkMcpFile,
	requireRealDirs,
	writeUnlessPresent,
} from "./_single-file.js";

/**
 * Cursor adapter — compiles Badi's Claude-centric source into Cursor's rules +
 * commands + mcp.json layout.
 *
 * Target layout:
 *   .cursor/
 *     rules/
 *       badi-main.mdc            # CLAUDE.md (always-apply rule)
 *     commands/
 *       <name>.md                # 1:1 from .claude/commands/, with preface
 *     mcp.json                   # copied from project-root .mcp.json
 *
 * Not supported by Cursor (reported as skippedComponents):
 *   hooks, skills, subagents (Cursor's agents are still beta; we do not emit).
 *
 * Content transform: commands and the main rule carry a short preface that
 * warns about Claude-specific path references (`.claude/hooks/...`, subagents)
 * that do not exist in a Cursor workspace. We keep the body verbatim — we do
 * not rewrite links, because they are still informative for the LLM even if
 * the paths are not accessible.
 */

// alwaysApply: true makes `globs` irrelevant per Cursor docs — omit it.
const BADI_RULE_HEADER = `---
description: Badi workflow rules for Cursor (compiled from Claude Code source)
alwaysApply: true
---
`;

const CURSOR_PREFACE = `> **Note:** This file was compiled by Badi from the Claude Code source format.
> \`.claude/hooks/\`, subagent and skill references do not work verbatim in the Cursor environment;
> use the content as a guide — paths are in the Claude Code context.

`;

function countSourceCommands(src) {
	const dir = join(src, "commands");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir).filter((f) => f.endsWith(".md")).length;
}

function countSourceSkills(src) {
	// v1.17+ vault: all skills are kept in the vault in the package (opt-in model)
	const vault = join(src, "skills-vault");
	const dir = existsSync(vault) ? vault : join(src, "skills");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir, { withFileTypes: true }).filter((d) =>
		d.isDirectory(),
	).length;
}

function countSourceHooks(src) {
	const dir = join(src, "hooks");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir).filter((f) => f.endsWith(".mjs") || f.endsWith(".sh"))
		.length;
}

/**
 * Wrap Claude-sourced content for Cursor: prepends preface; preserves body.
 * Exported for tests.
 */
export function transformCommand(content) {
	if (content.startsWith("> **Note:** This file was compiled by Badi"))
		return content;
	return CURSOR_PREFACE + content;
}

function put(target, rel, content, opts) {
	const status = writeUnlessPresent(target, rel, content, opts);
	if (status === "added") opts.result.created++;
}

function buildRule() {
	const claudeMd = resolve(PKG_ROOT, "CLAUDE.md");
	if (!existsSync(claudeMd)) return null;
	const body = readFileSync(claudeMd, "utf-8");
	return BADI_RULE_HEADER + CURSOR_PREFACE + body;
}

function compileRules(target, force, dryRun, result) {
	const ruleContent = buildRule();
	if (!ruleContent) return;
	put(target, ".cursor/rules/badi-main.mdc", ruleContent, {
		force,
		dryRun,
		result,
	});
}

/** The command files an install writes. */
function commandFiles(src) {
	const srcDir = join(src, "commands");
	if (!existsSync(srcDir)) return [];
	return readdirSync(srcDir)
		.filter((file) => file.endsWith(".md"))
		.map((file) => ({
			kind: "commands",
			name: file,
			rel: `.cursor/commands/${file}`,
			text: transformCommand(readFileSync(join(srcDir, file), "utf-8")),
		}));
}

function compileCommands(src, target, force, dryRun, result) {
	if (!existsSync(join(src, "commands"))) return;
	if (!dryRun) projectDir(target, ".cursor/commands", { create: true });
	for (const { rel, text } of commandFiles(src)) {
		put(target, rel, text, { force, dryRun, result });
	}
}

function compileMcp(target, force, dryRun, result) {
	const srcMcp = resolve(PKG_ROOT, ".mcp.json");
	if (!existsSync(srcMcp)) return;
	const body = readFileSync(srcMcp, "utf-8");
	put(target, ".cursor/mcp.json", body, { force, dryRun, result });
}

function buildSkippedReport(src) {
	const hooks = countSourceHooks(src);
	const skills = countSourceSkills(src);
	const skipped = [];
	if (hooks > 0) {
		skipped.push({
			component: "hooks",
			count: hooks,
			reason: "No hook equivalent in Cursor",
		});
	}
	if (skills > 0) {
		skipped.push({
			component: "skills",
			count: skills,
			reason: "No skill equivalent in Cursor",
		});
	}
	return skipped;
}

function runInstall({ target, src, force = false, dryRun = false }) {
	const result = { copied: 0, skipped: 0, created: 0 };
	requireRealDirs(target, [".cursor/rules", ".cursor/commands"]);
	compileRules(target, force, dryRun, result);
	compileCommands(src, target, force, dryRun, result);
	compileMcp(target, force, dryRun, result);
	result.skippedComponents = buildSkippedReport(src);
	result.totalCommands = countSourceCommands(src);
	return result;
}

export default {
	id: "cursor",
	name: "Cursor",
	supports: {
		rules: true,
		commands: true,
		mcp: true,
		subagents: false,
		hooks: false,
		skills: false,
	},

	detect(target) {
		return existsSync(join(target, ".cursor"));
	},

	install(opts) {
		return runInstall(opts);
	},

	update(opts) {
		const result = runInstall({ ...opts, force: !!opts.force });
		// A dry run with --force has not replaced them yet.
		if (!(opts.dryRun && opts.force)) {
			result.outdatedPrompts = countOutdatedPrompts(
				opts.target,
				commandFiles(opts.src),
			);
		}
		return result;
	},

	doctor({ target, src = TEMPLATE_DIR }) {
		const cursorDir = join(target, ".cursor");
		const checks = [];
		let pass = 0;
		let warn = 0;
		let fail = 0;

		const run = (label, fn) => {
			try {
				const r = fn();
				const status =
					r === true || r?.status === "pass"
						? "pass"
						: r === "warn"
							? "warn"
							: "fail";
				const detail = Array.isArray(r?.detail) ? { detail: r.detail } : {};
				checks.push({ label, status, ...detail });
				if (status === "pass") pass++;
				else if (status === "warn") warn++;
				else fail++;
			} catch (e) {
				checks.push({ label: `${label} (${e.message})`, status: "fail" });
				fail++;
			}
		};

		run(".cursor/ directory exists", () => existsSync(cursorDir));
		run(".cursor/rules/badi-main.mdc", () =>
			existsSync(join(cursorDir, "rules", "badi-main.mdc")),
		);
		run(".cursor/commands/ at least 1 command", () => {
			const d = join(cursorDir, "commands");
			if (!existsSync(d)) return false;
			const count = readdirSync(d).filter((f) => f.endsWith(".md")).length;
			return count >= 1 ? true : "warn";
		});
		run(".cursor/mcp.json (optional) is valid JSON", () =>
			checkMcpFile(target, ".cursor/mcp.json"),
		);

		return {
			pass,
			warn,
			fail,
			checks,
			outdatedPrompts: countOutdatedPrompts(target, commandFiles(src)),
		};
	},
};
