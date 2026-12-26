import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chalk } from "./cli.js";
import { parseFrontmatter } from "./frontmatter.js";
import { insideProject, plainEntry } from "./project-entry.js";
import {
	listProjectDir,
	ProjectFsError,
	projectDir,
	projectEntry,
	readProjectText,
	writeProjectFile,
} from "./project-fs.js";
import { printableMessage } from "./watchers/printable.js";

export { parseFrontmatter };

export function loadPreferences() {
	const prefFile = join(homedir(), ".config", "badi", "preferences.json");
	try {
		if (existsSync(prefFile)) {
			return JSON.parse(readFileSync(prefFile, "utf-8"));
		}
	} catch {
		// Default if preferences can't be read
	}
	return { defaultLanguages: ["en"] };
}

export function parseLanguageFlag(args) {
	const remaining = [];
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--lang") {
			i++; // skip the value if present — content is English-only (phase 1), --lang is a no-op
		} else {
			remaining.push(args[i]);
		}
	}
	// English-only: always EN. --lang is swallowed for backward compat but has no effect.
	return { languages: ["en"], remaining };
}

export function levenshteinDistance(a, b) {
	// Early exit: if the length gap is large, similarity is meaningless
	if (a === b) return 0;
	if (!a.length) return b.length;
	if (!b.length) return a.length;

	// O(n) memory — use a single line
	const m = a.length;
	const n = b.length;
	let prev = new Array(n + 1);
	let curr = new Array(n + 1);
	for (let j = 0; j <= n; j++) prev[j] = j;

	for (let i = 1; i <= m; i++) {
		curr[0] = i;
		for (let j = 1; j <= n; j++) {
			curr[j] =
				a[i - 1] === b[j - 1]
					? prev[j - 1]
					: 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
		}
		[prev, curr] = [curr, prev];
	}
	return prev[n];
}

export function calculateSimilarity(a, b) {
	const na = slugify(a);
	const nb = slugify(b);
	if (!na || !nb) return 0;
	const maxLen = Math.max(na.length, nb.length);
	const levSim = 1 - levenshteinDistance(na, nb) / maxLen;
	const wordsA = new Set(na.split("-").filter(Boolean));
	const wordsB = new Set(nb.split("-").filter(Boolean));
	const intersection = [...wordsA].filter((w) => wordsB.has(w)).length;
	const union = new Set([...wordsA, ...wordsB]).size;
	const jaccard = union > 0 ? intersection / union : 0;
	return levSim * 0.4 + jaccard * 0.6;
}

export function slugify(text) {
	return text
		.toLowerCase()
		.replace(/ı/g, "i")
		.replace(/ğ/g, "g")
		.replace(/ü/g, "u")
		.replace(/ş/g, "s")
		.replace(/ö/g, "o")
		.replace(/ç/g, "c")
		.replace(/[^a-z0-9\s-]/g, "")
		.trim()
		.replace(/\s+/g, "-")
		.replace(/-+/g, "-")
		.substring(0, 50);
}

export function getDateString() {
	const d = new Date();
	const yyyy = d.getFullYear();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${yyyy}-${mm}-${dd}`;
}

/** The workspace directory as a project path (see project-fs.js). */
export const WORKSPACE = ".claude/workspace";

/**
 * Create a workspace file. Returns its absolute path, or null when a file of
 * that name is already there. A link at the name, or on the way to it, throws.
 */
export function createWorkspaceFile(rel, content) {
	const file = `${WORKSPACE}/${rel}`;
	if (plainEntry(process.cwd(), file)) return null;
	writeProjectFile(process.cwd(), file, content, { ifExists: "refuse" });
	return join(process.cwd(), ...file.split("/"));
}

const IS_LINK =
	"is a symbolic link; badi does not follow links inside a project";

function noteSkipped(message) {
	console.error(chalk.yellow(`! ${message}`));
}

/** The workspace directory, or null when absent. Throws when it is a link. */
export function workspaceDir() {
	return projectDir(process.cwd(), WORKSPACE);
}

// Where project-fs.js starts from for a workspace directory given as a path:
// the project it belongs to, so that links on the way to it count, or the
// directory itself when it lies elsewhere.
function placeOf(workspaceBase) {
	const cwd = process.cwd();
	const rel = insideProject(cwd, workspaceBase);
	return rel === null
		? { root: workspaceBase, prefix: "." }
		: { root: cwd, prefix: rel };
}

/**
 * One regular file of the workspace: { name, rel, path, mtime, read }, or null
 * when it is absent. For a symbolic link, which is never followed, a note goes
 * to stderr and the answer is null as well. read() gives the text; for a file
 * that cannot be read (too large) it says so and gives null.
 */
export function workspaceFile(rel, workspaceBase = defaultBase()) {
	const { root, prefix } = placeOf(workspaceBase);
	const full = prefix === "." ? rel : `${prefix}/${rel}`;
	const entry = projectEntry(root, full);
	if (entry === "link") noteSkipped(`${printableMessage(full)} ${IS_LINK}`);
	if (entry !== "file") return null;
	const path = join(workspaceBase, ...rel.split("/"));
	return {
		name: rel.slice(rel.lastIndexOf("/") + 1),
		rel,
		path,
		mtime: lstatSync(path).mtime,
		read() {
			try {
				return readProjectText(root, full);
			} catch (e) {
				if (!(e instanceof ProjectFsError)) throw e;
				noteSkipped(e.message);
				return null;
			}
		},
	};
}

/**
 * The markdown files in a directory of the workspace, as workspaceFile() gives
 * them; empty when it is absent. Throws when the directory, or one above it,
 * is a symbolic link.
 */
export function workspaceFiles(dir, workspaceBase = defaultBase()) {
	const { root, prefix } = placeOf(workspaceBase);
	return (listProjectDir(root, `${prefix}/${dir}`) ?? [])
		.filter((e) => e.name.endsWith(".md"))
		.map((e) => workspaceFile(`${dir}/${e.name}`, workspaceBase))
		.filter(Boolean);
}

const defaultBase = () => join(process.cwd(), ...WORKSPACE.split("/"));

export function loadCustomTemplate(name) {
	// The name can come from the `extends` field of another template.
	const rel = `${WORKSPACE}/sablonlar/${name}.md`;
	const content = readProjectText(process.cwd(), rel);
	if (content === null) return null;
	const filePath = join(process.cwd(), rel);
	const { meta, body } = parseFrontmatter(content);
	return { meta, body, filePath };
}

export function resolveTemplate(name, visited = new Set()) {
	if (visited.has(name)) {
		console.error(
			chalk.red(
				`Circular inheritance detected: ${printableMessage([...visited, name].join(" -> "))}`,
			),
		);
		process.exit(1);
	}
	visited.add(name);
	const tmpl = loadCustomTemplate(name);
	if (!tmpl) {
		console.error(chalk.red(`Template not found: ${printableMessage(name)}`));
		process.exit(1);
	}
	const validBases = ["post", "carousel", "video", "gorsel", "takvim"];
	if (tmpl.meta.extends && !validBases.includes(tmpl.meta.extends)) {
		return resolveTemplate(tmpl.meta.extends, visited);
	}
	return tmpl;
}

export function mergeTemplateContent(baseContent, customBody) {
	if (!customBody) return baseContent;
	const baseSections = new Map();
	const baseLines = baseContent.split("\n");
	let currentKey = "__intro__";
	let currentLines = [];
	for (const line of baseLines) {
		if (line.startsWith("## ")) {
			baseSections.set(currentKey, currentLines.join("\n"));
			currentKey = line;
			currentLines = [line];
		} else {
			currentLines.push(line);
		}
	}
	baseSections.set(currentKey, currentLines.join("\n"));

	const customSections = customBody.split(/(?=^## )/m).filter(Boolean);
	for (const section of customSections) {
		const firstLine = section.split("\n")[0];
		if (firstLine.startsWith("## ")) {
			baseSections.set(firstLine, section);
		} else {
			baseSections.set("__custom__", section);
		}
	}

	return [...baseSections.values()].join("\n");
}

export function searchWorkspaceFiles(workspaceBase, query, filters = {}) {
	const subdirs = [
		"icerikler",
		"senaryolar",
		"gorseller",
		"takvim",
		"sablonlar",
	];
	const results = [];
	const queryLower = query.toLowerCase();
	const queryWords = slugify(query).split("-").filter(Boolean);

	for (const dir of subdirs) {
		for (const file of workspaceFiles(dir, workspaceBase)) {
			const { name: f, path: fullPath, mtime } = file;
			const content = file.read();
			if (content === null) continue;
			const contentLower = content.toLowerCase();

			// Filters
			if (
				filters.platform &&
				!contentLower.includes(filters.platform.toLowerCase())
			)
				continue;
			if (filters.tur) {
				const typeMap = {
					post: "icerikler",
					carousel: "icerikler",
					video: "senaryolar",
					gorsel: "gorseller",
					takvim: "takvim",
				};
				if (typeMap[filters.tur] && typeMap[filters.tur] !== dir) continue;
			}
			if (filters.son) {
				const cutoff = new Date(Date.now() - filters.son * 86400000);
				if (mtime < cutoff) continue;
			}
			if (
				filters.hashtag &&
				!contentLower.includes(`#${filters.hashtag.toLowerCase()}`)
			)
				continue;

			// Compute score
			let score = 0;
			for (const word of queryWords) {
				const regex = new RegExp(word, "gi");
				const matches = contentLower.match(regex);
				if (matches) score += matches.length;
			}
			if (score === 0 && !f.toLowerCase().includes(queryLower)) continue;

			// Filename bonus
			if (f.toLowerCase().includes(queryLower)) score += 5;

			// Recency bonus
			const ageMs = Date.now() - mtime.getTime();
			if (ageMs < 7 * 86400000) score *= 1.5;
			else if (ageMs < 30 * 86400000) score *= 1.2;

			// Extract snippet
			const lines = content.split("\n");
			let snippet = "";
			for (const line of lines) {
				if (line.toLowerCase().includes(queryLower)) {
					snippet = line.trim().substring(0, 80);
					break;
				}
			}

			const typeIcon = {
				icerikler: "P",
				senaryolar: "V",
				gorseller: "G",
				takvim: "T",
				sablonlar: "S",
			};
			results.push({
				file: f,
				path: fullPath,
				dir,
				icon: typeIcon[dir] || "?",
				date: f.match(/^\d{4}-\d{2}-\d{2}/)
					? f.substring(0, 10)
					: mtime.toISOString().substring(0, 10),
				score: Math.round(score * 10) / 10,
				snippet,
			});
		}
	}

	// Brand voice files
	for (const mf of ["marka-sesi.md", "marka-sesi-en.md"]) {
		const file = workspaceFile(mf, workspaceBase);
		if (file?.read()?.toLowerCase().includes(queryLower)) {
			results.push({
				file: mf,
				path: file.path,
				dir: "workspace",
				icon: "M",
				date: file.mtime.toISOString().substring(0, 10),
				score: 2,
				snippet: "Brand voice guide",
			});
		}
	}

	return results.sort((a, b) => b.score - a.score);
}

export function checkDuplicates(konu, workspaceBase) {
	const subdirs = ["icerikler", "senaryolar", "gorseller", "takvim"];
	const similar = [];
	for (const dir of subdirs) {
		for (const { name: f } of workspaceFiles(dir, workspaceBase)) {
			const titlePart = f
				.replace(/^\d{4}-\d{2}-\d{2}-/, "")
				.replace(/-?(en|brief|carousel|takvim)?\.md$/, "");
			const sim = calculateSimilarity(konu, titlePart.replace(/-/g, " "));
			if (sim >= 0.6) {
				similar.push({ file: f, dir, similarity: Math.round(sim * 100) });
			}
		}
	}
	return similar;
}
