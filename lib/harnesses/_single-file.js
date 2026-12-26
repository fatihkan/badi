import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chalk, PKG_ROOT } from "../cli.js";
import {
	copyIntoProject,
	copyWithinProject,
	projectDir,
	projectEntry,
	readProjectText,
	toProjectRel,
	writeProjectFile,
} from "../project-fs.js";

// _single-file.js — shared harness factory (v1.30 review C1 fix).
//
// the gemini / windsurf / agents adapters shared more than 80% of the same code
// (553 lines, count*, build*, runInstall, doctor). This module abstracts the
// shared signature; each adapter only declares its own configuration.
//
// Configuration:
//   id: "windsurf"
//   name: "Windsurf"
//   filename: ".windsurfrules"             // target file (single-file rules)
//   skippedReasons: {                       // a reason per component
//     hooks: "Windsurf has no hook equivalent",
//     skills: "...",
//     subagents: "...",
//     commands: "...",
//   }
//   extraWriter (optional):                 // .gemini/settings.json for gemini
//     ({ target, src, force, dryRun, result }) => void
//   ensureDir (optional):                   // the .gemini/ directory for gemini
//     (target) => string | null             // a path inside the project
//
// The adapter ultimately exports { id, name, supports, detect, install, update, doctor }
// — as before.

// ─── Writing into the project, shared by all harness adapters ───
//
// The project may be a fresh clone, and git stores symbolic links. Everything
// goes through lib/project-fs.js: a linked directory is refused, and a link at
// the name of a file is left alone with a warning, with --force as well, which
// is what copyRecursive() does for .claude/.

/** projectEntry(), for a target that a dry run may not have created yet. */
export function entryAt(target, rel) {
	return existsSync(target) ? projectEntry(target, rel) : null;
}

/**
 * Refuse linked directories before the first write, so that one found half way
 * does not leave a partial install behind.
 * @param {string[]} rels  directories below the project; absent ones are fine
 */
export function requireRealDirs(target, rels) {
	if (!existsSync(target)) return;
	for (const rel of rels) projectDir(target, rel);
}

function placeFile(target, rel, write, { force, dryRun, result }) {
	const existing = entryAt(target, rel);
	if (existing !== null && existing !== "file") {
		const what = existing === "link" ? "a symbolic link" : "not a regular file";
		console.log(
			`  ${chalk.yellow("!!")} ${rel} is ${what}: skipped, nothing is written there`,
		);
		result.skipped++;
		return "skipped";
	}
	if (existing && !force) {
		result.skipped++;
		return "skipped";
	}
	if (!dryRun) write({ ifExists: existing ? "replace" : "refuse" });
	result.copied++;
	return existing ? "overwritten" : "added";
}

/**
 * Write `text` to a file of the project; an existing one only with `force`.
 * @returns {"added"|"overwritten"|"skipped"}
 */
export function writeUnlessPresent(target, rel, text, opts) {
	return placeFile(
		target,
		rel,
		(how) => writeProjectFile(target, rel, text, how),
		opts,
	);
}

/** The same for a copy of `src`, a file of the badi package. */
export function copyUnlessPresent(target, rel, src, opts) {
	return placeFile(
		target,
		rel,
		(how) => copyIntoProject(target, rel, src, how),
		opts,
	);
}

/**
 * The part of `update --force` that replaces the user's own files: save them
 * into the backup directory of this update, then run `overwrite`.
 *
 * @param {object} opts
 * @param {object} opts.backup  see hookBackup() in lib/helpers.js
 * @param {{rel: string, name?: string, by?: string, text?: string}[]} opts.files
 *   what is about to be overwritten; `by` is the package file that replaces it,
 *   or `text` the content, and a project file that is the same needs no copy
 * @param {() => object} opts.overwrite
 * @returns {{result: object, saved: string[]}}  what `overwrite` returned, and
 *   the project files that were (or in a dry run, would be) saved
 */
export function saveBeforeOverwrite({
	target,
	backup,
	files,
	dryRun,
	overwrite,
}) {
	const saved = [];
	// A linked .claude is reported by the copy itself, before it writes.
	const usable = entryAt(target, ".claude") === "dir" ? files : [];
	for (const { rel, name = basename(rel), by, text } of usable) {
		if (entryAt(target, rel) !== "file") continue;
		const next =
			text ?? (by && existsSync(by) ? readFileSync(by, "utf-8") : null);
		if (next !== null && readProjectText(target, rel) === next) continue;
		if (!dryRun) {
			const dir = toProjectRel(target, backup.create());
			// Settings can hold tokens.
			const mode = rel.endsWith(".json") ? { mode: 0o600 } : {};
			copyWithinProject(target, rel, `${dir}/${name}`, {
				ifExists: "refuse",
				...mode,
			});
		}
		saved.push(rel);
	}
	try {
		return { result: overwrite(), saved };
	} catch (e) {
		// Refused before the first write: the copies back nothing up.
		if (/Nothing was copied/.test(e?.message)) backup.discard({ all: true });
		throw e;
	}
}

/**
 * The doctor check for a file with MCP servers. It is optional: badi writes one
 * only when its own package holds a .mcp.json, and the npm package does not.
 */
export function checkMcpFile(target, rel) {
	const file = join(target, rel);
	if (!existsSync(file)) {
		return {
			status: "pass",
			detail: ["not there, and not needed: it would list MCP servers"],
		};
	}
	JSON.parse(readFileSync(file, "utf-8"));
	return true;
}

export function countSourceCommands(src) {
	const dir = join(src, "commands");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir).filter((f) => f.endsWith(".md")).length;
}

export function countSourceHooks(src) {
	const dir = join(src, "hooks");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir).filter((f) => f.endsWith(".mjs") || f.endsWith(".sh"))
		.length;
}

export function countSourceSkills(src) {
	const vault = join(src, "skills-vault");
	const dir = existsSync(vault) ? vault : join(src, "skills");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir, { withFileTypes: true }).filter((d) =>
		d.isDirectory(),
	).length;
}

export function countSourceAgents(src) {
	const dir = join(src, "agents");
	if (!existsSync(dir)) return 0;
	return readdirSync(dir).filter((f) => f.endsWith(".md")).length;
}

/**
 * Merges canonical CLAUDE.md + memory + knowledge-base into a single string.
 * All single-file harnesses read the same source.
 */
export function buildMergedDoc(src) {
	const sections = [];
	const claudeMd = resolve(PKG_ROOT, "CLAUDE.md");
	if (existsSync(claudeMd)) {
		sections.push(readFileSync(claudeMd, "utf-8").trim());
	}
	const memoryMd = join(src, "memory.md");
	if (existsSync(memoryMd)) {
		sections.push(
			`\n---\n\n# Project Memory\n\n${readFileSync(memoryMd, "utf-8").trim()}`,
		);
	}
	const kbMd = join(src, "knowledge-base.md");
	if (existsSync(kbMd)) {
		sections.push(
			`\n---\n\n# Knowledge Base\n\n${readFileSync(kbMd, "utf-8").trim()}`,
		);
	}
	return sections.length ? `${sections.join("\n\n")}\n` : null;
}

function compileFile(src, target, filename, force, dryRun, result) {
	const content = buildMergedDoc(src);
	if (!content) return;
	const status = writeUnlessPresent(target, filename, content, {
		force,
		dryRun,
		result,
	});
	if (status === "added") result.created++;
}

function buildSkippedReport(src, reasons) {
	const hooks = countSourceHooks(src);
	const skills = countSourceSkills(src);
	const agents = countSourceAgents(src);
	const commands = countSourceCommands(src);
	const skipped = [];
	if (hooks > 0 && reasons.hooks)
		skipped.push({ component: "hooks", count: hooks, reason: reasons.hooks });
	if (skills > 0 && reasons.skills)
		skipped.push({
			component: "skills",
			count: skills,
			reason: reasons.skills,
		});
	if (agents > 0 && reasons.subagents)
		skipped.push({
			component: "subagents",
			count: agents,
			reason: reasons.subagents,
		});
	if (commands > 0 && reasons.commands)
		skipped.push({
			component: "commands",
			count: commands,
			reason: reasons.commands,
		});
	return skipped;
}

/**
 * Factory — create a single-file harness adapter.
 * The former 3 adapters (gemini/windsurf/agents) wrap this.
 */
export function buildSingleFileHarness({
	id,
	name,
	filename,
	supports,
	skippedReasons,
	extraWriter,
	ensureDir,
	doctorChecks,
}) {
	const detectFiles = [filename];

	function runInstall({ target, src, force = false, dryRun = false }) {
		const result = { copied: 0, skipped: 0, created: 0 };
		if (ensureDir && !dryRun) {
			const dir = ensureDir(target);
			const rel = dir ? toProjectRel(target, resolve(target, dir)) : null;
			// Refuses a linked directory, before anything is written.
			if (rel && projectDir(target, rel) === null) {
				projectDir(target, rel, { create: true });
				result.created++;
			}
		}
		compileFile(src, target, filename, force, dryRun, result);
		if (typeof extraWriter === "function") {
			extraWriter({ target, src, force, dryRun, result });
		}
		result.skippedComponents = buildSkippedReport(src, skippedReasons || {});
		return result;
	}

	return {
		id,
		name,
		supports: supports || {
			rules: true,
			commands: false,
			mcp: false,
			subagents: false,
			hooks: false,
			skills: false,
		},

		detect(target) {
			return detectFiles.some((f) => existsSync(join(target, f)));
		},

		install(opts) {
			return runInstall(opts);
		},

		update(opts) {
			return runInstall({ ...opts, force: !!opts.force });
		},

		doctor({ target }) {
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

			// Default: target file existence
			run(`${filename} present`, () => existsSync(join(target, filename)));
			// Adapter-specific extra checks (.gemini/settings.json for gemini)
			if (Array.isArray(doctorChecks)) {
				for (const c of doctorChecks) run(c.label, () => c.fn(target));
			}

			return { pass, warn, fail, checks };
		},
	};
}

// Re-export internal helpers — for tests and most adapters
export { buildSkippedReport, compileFile };
