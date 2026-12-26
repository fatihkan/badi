// Skills auto-router — keyword-based prompt → skill matcher.
//
// Builds a keyword index from the SKILL.md descriptions in the vault,
// scores against the user prompt. When integrated with the UserPromptSubmit
// hook, it enables automatic skill activation based on prompt type
// (does not write to the filesystem; injects per-turn context).
//
// Algorithm:
//  1. Tokenize prompt (lowercase, non-word split, stopword filter)
//  2. For each skill, extract a keyword set from the description + the
//     "triggers on:" list
//  3. Skill score = shared token count (description: 1x, triggers: 3x)
//  4. Threshold: score >= 1 is matched, in descending score order
//  5. Return the top K

import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { listProjectDir, readProjectText } from "./project-fs.js";

const STOPWORDS = new Set([
	"the",
	"a",
	"an",
	"is",
	"are",
	"was",
	"were",
	"be",
	"been",
	"being",
	"have",
	"has",
	"had",
	"do",
	"does",
	"did",
	"will",
	"would",
	"should",
	"could",
	"may",
	"might",
	"must",
	"can",
	"to",
	"of",
	"in",
	"on",
	"at",
	"by",
	"for",
	"with",
	"about",
	"into",
	"through",
	"during",
	"and",
	"or",
	"but",
	"if",
	"as",
	"this",
	"that",
	"these",
	"those",
	"it",
	"its",
	"i",
	"you",
	"we",
	"they",
	"he",
	"she",
	"what",
	"which",
	"who",
	"how",
	"why",
	"where",
	"when",
	"ben",
	"sen",
	"biz",
	"bir",
	"icin",
	"ile",
	"ve",
	"veya",
	"ama",
	"su",
	"bu",
	"ne",
	"nasil",
	"nicin",
	"olan",
	"olmak",
	"yap",
	"yapmak",
	"et",
	"etmek",
	"var",
	"yok",
	"iste",
	"lutfen",
	"please",
	"help",
	"need",
	"want",
	"make",
	"create",
	"build",
]);

// What is indexed ends up in a prompt or an MCP answer, and the vault belongs
// to the project. A link in the repository must not turn a skill into some
// other file, so everything is read through lib/project-fs.js. An entry that
// is a link, unreadable or larger than this is left out: the router runs before
// a prompt and has nothing to throw at.
const MAX_ENTRY_BYTES = 128 * 1024;

// The project is what holds .claude/, which may be a link itself. A path
// without one (a vault elsewhere) is checked from its parent down.
function placeOf(path) {
	const abs = resolve(path);
	const parts = abs.split(sep);
	const at = parts.lastIndexOf(".claude");
	const root = at > 0 ? parts.slice(0, at).join(sep) + sep : dirname(abs);
	return { root, rel: relative(root, abs).split(sep).join("/") };
}

function readEntry(path) {
	try {
		const { root, rel } = placeOf(path);
		return readProjectText(root, rel, { maxBytes: MAX_ENTRY_BYTES });
	} catch {
		return null;
	}
}

function listEntries(dir, type) {
	try {
		const { root, rel } = placeOf(dir);
		return (listProjectDir(root, rel) ?? [])
			.filter((e) => e.type === type)
			.map((e) => e.name);
	} catch {
		return [];
	}
}

function tokenize(text) {
	return String(text || "")
		.toLowerCase()
		.split(/[^a-z0-9-]+/i)
		.filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

function parseFrontmatter(content) {
	const m = content.match(/^---\s*\n([\s\S]*?)\n---/);
	if (!m) return null;
	const fm = {};
	for (const line of m[1].split("\n")) {
		const kv = line.match(/^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/);
		if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
	}
	return fm;
}

/**
 * Builds the keyword index for a skill.
 * Token set from the description + the "Triggers on: ..." list.
 *
 * @returns { name, descriptionTokens, triggerTokens, body }
 */
export function indexSkill(skillDir) {
	const content = readEntry(join(skillDir, "SKILL.md"));
	if (content === null) return null;
	const fm = parseFrontmatter(content);
	if (!fm?.name) return null;

	const description = fm.description || "";
	const descriptionTokens = new Set(tokenize(description));

	// The "Triggers on: X, Y, Z" pattern may be embedded inside the description
	const triggerMatch = description.match(/triggers?\s+on:\s*([^.]+)/i);
	const triggerTokens = new Set(triggerMatch ? tokenize(triggerMatch[1]) : []);

	return {
		name: fm.name,
		description,
		descriptionTokens,
		triggerTokens,
		body: content,
	};
}

/**
 * Builds the keyword index for a command file.
 * Commands have no frontmatter; the first line is a short description.
 *
 * @param {string} filePath  full path to the .md file
 * @returns { name, description, descriptionTokens, triggerTokens, body } | null
 */
export function indexCommandFile(filePath) {
	const content = readEntry(filePath);
	if (content === null) return null;
	const name = basename(filePath).replace(/\.md$/, "");
	if (!name) return null;

	const firstLine = content.split("\n")[0].trim();
	const description = firstLine.replace(/^#+\s*/, "");
	const descriptionTokens = new Set(tokenize(description));

	return {
		name,
		description,
		descriptionTokens,
		triggerTokens: new Set(),
		body: content,
	};
}

/**
 * Index every command in the commands-vault directory.
 */
export function buildCommandIndex(vaultDir) {
	return listEntries(vaultDir, "file")
		.filter((name) => name.endsWith(".md"))
		.map((name) => indexCommandFile(join(vaultDir, name)))
		.filter(Boolean);
}

/**
 * Index every skill in the vault.
 */
export function buildSkillIndex(vaultDir) {
	return listEntries(vaultDir, "dir")
		.map((name) => indexSkill(join(vaultDir, name)))
		.filter(Boolean);
}

/**
 * Score the most relevant skills against a prompt.
 *
 * @param {string} prompt
 * @param {Array} index — buildSkillIndex output
 * @param {Object} opts
 * @param {number} [opts.minScore=2]      threshold score
 * @param {number} [opts.top=3]           How many skills to return at most
 * @param {number} [opts.descWeight=1]    description token weight
 * @param {number} [opts.triggerWeight=3] trigger token weight
 * @returns Array<{ name, score, matched: { description, triggers } }>
 */
export function routePrompt(prompt, index, opts = {}) {
	const { minScore = 2, top = 3, descWeight = 1, triggerWeight = 3 } = opts;

	const promptTokens = new Set(tokenize(prompt));
	if (promptTokens.size === 0) return [];

	const scored = [];
	for (const skill of index) {
		const matchedDesc = [];
		const matchedTrig = [];
		for (const t of promptTokens) {
			if (skill.triggerTokens.has(t)) matchedTrig.push(t);
			else if (skill.descriptionTokens.has(t)) matchedDesc.push(t);
		}
		const score =
			matchedDesc.length * descWeight + matchedTrig.length * triggerWeight;
		if (score >= minScore) {
			scored.push({
				name: skill.name,
				score,
				matched: { description: matchedDesc, triggers: matchedTrig },
			});
		}
	}

	scored.sort((a, b) => b.score - a.score);
	return scored.slice(0, top);
}

/**
 * Concatenates the matched skills' SKILL.md bodies and produces a context blob.
 * Passed to Claude as UserPromptSubmit additionalContext from the hook.
 *
 * @param {Array} matched — routePrompt output
 * @param {Array} index   — buildSkillIndex output
 * @returns string — markdown blob
 */
export function buildContextInjection(matched, index) {
	if (matched.length === 0) return "";
	const byName = new Map(index.map((s) => [s.name, s]));
	const sections = [];
	for (const m of matched) {
		const skill = byName.get(m.name);
		if (!skill) continue;
		sections.push(`## Skill: ${skill.name} (auto-routed)\n\n${skill.body}`);
	}
	if (sections.length === 0) return "";
	const header = `# Auto-Activated Skills (${matched.length})\n\nBased on your prompt, the Badi router automatically activated these skills:\n${matched.map((m) => `- **${m.name}** (score: ${m.score})`).join("\n")}\n\n---\n`;
	return header + sections.join("\n\n---\n\n");
}

/**
 * Produces a context blob for the matched commands.
 * Not the FULL command body, just a "command available" reminder
 * is injected — DX-focused, token-aware.
 *
 * @param {Array} matched — routePrompt output
 * @param {Array} index   — buildCommandIndex output
 * @returns string — markdown blob
 */
export function buildCommandHint(matched, index) {
	if (matched.length === 0) return "";
	const byName = new Map(index.map((s) => [s.name, s]));
	const lines = [];
	for (const m of matched) {
		const cmd = byName.get(m.name);
		if (!cmd) continue;
		const desc = cmd.description.slice(0, 120);
		lines.push(`- **/${cmd.name}** — ${desc}`);
	}
	if (lines.length === 0) return "";
	return `# Suggested Commands (${lines.length})\n\nBased on your prompt, the Badi router suggests these commands:\n\n${lines.join("\n")}\n`;
}
