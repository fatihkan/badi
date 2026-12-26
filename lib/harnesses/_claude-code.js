// Does a project use Claude Code, when another harness has files in it too?
//
// The directory .claude/ alone does not answer that. The Qwen Code install
// fills it (hook scripts, commands, skills and settings.json), and `badi agent
// create` puts watchers there for every harness. What counts is a file that the
// Claude Code install writes, or Claude Code itself, and that no install for
// another harness ever wrote. As released:
//
//   file                          written by an install for
//   CLAUDE.md                     Claude Code
//   .claude/CLAUDE.md             none; Claude Code reads it there as well
//   .claude/settings.local.json   none; Claude Code keeps permissions there
//   .claude/settings.json         Claude Code; Qwen Code since badi 1.37.0
//   .claude/knowledge-base.md     Claude Code; Qwen Code from a source checkout
//                                 of badi 1.37.0 to 1.38.1
//
// badi 1.37.0 was also the first to write a settings.json without the matchers
// "new" and "resumed". One that has them, or the older .sh or relative hook
// commands, therefore comes from a Claude Code install. A settings.json of 1.37.0
// to 1.38.1 is the same file for both, so beside Qwen Code files it proves
// nothing: unclearClaudeCode() then says so.

import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import {
	deadMatchers,
	readSettings,
	rewriteSettingsText,
	SETTINGS_REL,
	surveyHooks,
} from "./_hook-wiring.js";
import agents from "./agents.js";
import cursor from "./cursor.js";
import gemini from "./gemini.js";
import qwen from "./qwen.js";
import windsurf from "./windsurf.js";

const OTHERS = [cursor, gemini, windsurf, agents, qwen];
const MARKERS = [
	"CLAUDE.md",
	".claude/CLAUDE.md",
	".claude/settings.local.json",
];
const KNOWLEDGE_REL = ".claude/knowledge-base.md";

// Is there anything at the name? A dangling link counts: update has to refuse
// it, not to report that nothing is installed.
function isPresent(target, rel) {
	try {
		return Boolean(
			lstatSync(join(target, ...rel.split("/")), { throwIfNoEntry: false }),
		);
	} catch {
		return false; // the project "directory" is a file
	}
}

/** Was this settings.json written before badi knew Qwen Code? */
function isFromBeforeQwen(settings) {
	return (
		surveyHooks(settings).some((h) => /^(legacy|relative)/.test(h.kind)) ||
		deadMatchers({ rel: SETTINGS_REL, settings }).length > 0
	);
}

/** Is Claude Code set up in this project? */
export function detectClaudeCode(target) {
	if (!isPresent(target, ".claude")) return false;
	if (!OTHERS.some((h) => h.detect(target))) return true;
	if (MARKERS.some((rel) => isPresent(target, rel))) return true;
	if (!qwen.detect(target)) return isPresent(target, SETTINGS_REL);
	return isFromBeforeQwen(readSettings(target, SETTINGS_REL).settings);
}

/**
 * For a project that detectClaudeCode() did not recognise: what is there all
 * the same that a Claude Code install may have left.
 * @returns {string[]}  lines to print; empty when nothing points that way
 */
export function unclearClaudeCode(target) {
	if (!existsSync(target) || !isPresent(target, ".claude")) return [];
	const found = [];
	const file = readSettings(target, SETTINGS_REL);
	if (file.state === "error") found.push(`${SETTINGS_REL} ${file.reason}`);
	if (file.state === "ok") {
		const { hooks: _hooks, ...others } = file.settings;
		const own =
			Object.keys(others).length > 0 ||
			surveyHooks(file.settings).some((h) => h.name === null);
		if (own) {
			found.push(`${SETTINGS_REL} holds settings that badi did not write`);
		} else if (rewriteSettingsText(file.text).changes.length > 0) {
			found.push(
				`${SETTINGS_REL} holds hook timeouts of badi 1.37.0 to 1.38.1, which wrote the same file for Claude Code and for Qwen Code`,
			);
		}
	}
	if (isPresent(target, KNOWLEDGE_REL)) found.push(`${KNOWLEDGE_REL} is there`);
	if (!qwen.detect(target) && isPresent(target, ".claude/hooks/_util.mjs")) {
		found.push("the hook scripts of badi are in .claude/hooks");
	}
	if (found.length === 0) return [];
	return [
		"Claude Code was left out: nothing shows for certain that this project uses it.",
		...found.map((line) => `  ${line}`),
		"If it does, run: badi update --harness claude  (adds CLAUDE.md, by which badi recognises it from then on)",
	];
}
