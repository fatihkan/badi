// Which tools the skills in a project pre-approve, and how `badi update`
// narrows the lists that badi itself once wrote.
//
// `allowed-tools` in a SKILL.md is a grant: Claude Code runs the listed tools
// without a permission prompt while the skill is active. Up to v1.38.1 most
// skills listed Bash, Write and Edit. The package now ships reading only, but
// an update leaves existing files alone, so installed copies kept the old list.
//
// The file is project content. A line is replaced only when it EQUALS what badi
// shipped for that very skill, and the new line comes from the package; any
// other line is somebody's own choice and stays.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	listProjectDir,
	ProjectFsError,
	printable,
	readProjectBytes,
	writeProjectFile,
} from "../project-fs.js";
import { parseAllowedTools } from "../skills/schema.js";

export const VAULT_REL = ".claude/skills-vault";
export const ACTIVE_REL = ".claude/skills";
const MAX_SKILL_BYTES = 1024 * 1024;

/**
 * Every line badi shipped before, with the skills it was shipped for. Taken
 * from the git history; tests/skill-grants.test.js compares the two.
 */
export const OLD_GRANTS = {
	"allowed-tools: Read Write Edit Bash Grep": [
		"ai-automation",
		"consulting",
		"content",
		"customer-success",
		"data-analytics",
		"design",
		"development",
		"devops",
		"ecommerce",
		"email",
		"expo-app-config",
		"expo-config-plugin",
		"expo-dev-client",
		"expo-eas-build",
		"expo-eas-submit",
		"expo-eas-update",
		"expo-modules",
		"expo-notifications",
		"expo-orchestrator",
		"expo-prebuild",
		"expo-router",
		"expo-troubleshooting",
		"finance",
		"frontend-taste",
		"marketing",
		"mobile",
		"pentest-ad",
		"pentest-api",
		"pentest-bizlogic",
		"pentest-bugbounty",
		"pentest-cicd",
		"pentest-cloud",
		"pentest-credentials",
		"pentest-ctf",
		"pentest-forensics",
		"pentest-llm",
		"pentest-malware",
		"pentest-mobile",
		"pentest-orchestrator",
		"pentest-privesc",
		"pentest-recon",
		"pentest-stig",
		"pentest-web",
		"pentest-wireless",
		"product",
		"productivity",
		"sales",
		"security",
		"security-check",
		"seo",
		"social-media",
		"startup",
		"testing",
	],
	"allowed-tools: Read Write Edit Grep": [
		"pentest-detection",
		"pentest-engagement",
		"pentest-exploit-chain",
		"pentest-opsec-evidence",
		"pentest-report",
		"pentest-social",
		"pentest-threat-model",
		"seo-crawl-budget",
	],
	"allowed-tools: Read Write Edit Bash Grep WebSearch WebFetch": [
		"market-research",
	],
};
const OLD_LINE = new Map(
	Object.entries(OLD_GRANTS).flatMap(([line, names]) =>
		names.map((name) => [name, line]),
	),
);

/**
 * The allowed-tools entries of the front matter: { start, end, line, more },
 * with `start` and `end` as offsets of the line without its line break, and
 * `more` the lines below that continue the value (a list, a folded scalar).
 */
function grantLines(text) {
	const lines = [];
	let at = 0;
	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		lines.push({ start: at, end: at + line.length, line });
		at += raw.length + 1;
		if (lines.length === 1 && line.trimEnd() !== "---") return [];
		if (lines.length > 1 && line.trimEnd() === "---") {
			return lines.flatMap((l, i) => {
				if (!/^(["']?)allowed-tools\1\s*:/.test(l.line)) return [];
				const rest = lines.slice(i + 1);
				const next = rest.findIndex((r) => /^[^\s-]|^---/.test(r.line));
				const more = rest.slice(0, next).map((r) => r.line);
				return [{ ...l, more: more.filter((m) => m.trim() !== "") }];
			});
		}
	}
	return []; // never closed: no front matter
}

/** Is this still the line badi once shipped for `name`, on its own? */
function isOldGrant(name, found) {
	return (
		found.length === 1 &&
		found[0].more.length === 0 &&
		OLD_LINE.has(name) &&
		found[0].line.trim() === OLD_LINE.get(name)
	);
}

/** The line the package ships now for a skill, or null. */
function shippedLine(src, name) {
	const file = join(src, "skills-vault", name, "SKILL.md");
	if (!existsSync(file)) return null;
	const found = grantLines(readFileSync(file, "latin1"));
	return found.length === 1 ? found[0].line.trim() : null;
}

/**
 * The skills half of `badi update`: narrow the copies that still carry a list
 * badi shipped, in the vault and among the activated skills.
 *
 * @param {object} opts
 * @param {string} opts.root  the project directory
 * @param {string} opts.src  the package's .claude/ directory
 * @param {string[]} [opts.dirs]  where to look
 * @param {boolean} [opts.dryRun]
 * @returns {{changes: {file: string, from: string, to: string}[],
 *   links: string[], warnings: string[], error: string|null}}  `changes` names
 *   what was (or in a dry run, would be) changed; `links` the skills that are
 *   symbolic links and were not looked into; `error` says that a file could not
 *   be changed
 */
export function narrowSkillGrants({
	root,
	src,
	dirs = [VAULT_REL, ACTIVE_REL],
	dryRun = false,
}) {
	const out = { changes: [], links: [], warnings: [], error: null };
	const failed = (e) => {
		if (!(e instanceof ProjectFsError)) throw e;
		if (e.code === "IO") out.error ??= e.message;
		else out.warnings.push(`${e.message}; its allowed-tools were not checked`);
	};
	// A dry run may be about a directory that does not exist yet.
	if (!existsSync(root)) return out;
	for (const dir of dirs) {
		let entries = [];
		try {
			entries = listProjectDir(root, dir) ?? [];
		} catch (e) {
			failed(e);
		}
		for (const { name, type } of entries) {
			if (!OLD_LINE.has(name)) continue;
			if (type === "link") {
				out.links.push(`${dir}/${name}`);
				continue;
			}
			const file = `${dir}/${name}/SKILL.md`;
			try {
				const bytes = readProjectBytes(root, file, {
					maxBytes: MAX_SKILL_BYTES,
				});
				// latin1 gives every byte its own character, there and back.
				const text = bytes?.toString("latin1") ?? "";
				const found = grantLines(text);
				if (!isOldGrant(name, found)) continue;
				const to = shippedLine(src, name);
				const { start, end, line } = found[0];
				if (to === null || to === line.trim()) continue;
				if (!dryRun) {
					const next = text.slice(0, start) + to + text.slice(end);
					writeProjectFile(root, file, Buffer.from(next, "latin1"));
				}
				out.changes.push({ file, from: OLD_LINE.get(name), to });
			} catch (e) {
				failed(e);
			}
		}
	}
	return out;
}

// ─── badi doctor ───

const READ_ONLY = /^(Read|Grep|Glob)(\(|$)/;
// Tools that take a rule in parentheses, as in Bash(git status *).
const SCOPED =
	/^(?:Bash|PowerShell|Edit|MultiEdit|Write|NotebookEdit|WebFetch|WebSearch|Agent|Task|Skill)\(([^()]+)\)$/;

/**
 * Does this entry allow more than reading, without a limit? A rule made of
 * wildcards alone is none, and a tool badi does not know counts as broad.
 */
function isBroad(tool) {
	if (READ_ONLY.test(tool)) return false;
	const scope = SCOPED.exec(tool)?.[1].replace(/^domain:/, "");
	return scope === undefined || !/[\p{L}\p{N}]/u.test(scope);
}
const MAX_LINES = 20;

/** Every tool the front matter names, however the value is written. */
function declaredTools(found) {
	return found.flatMap(({ line, more }) => {
		const value = [line.slice(line.indexOf(":") + 1), ...more]
			.map((part) =>
				part
					.replace(/(^|\s)#.*$/, "")
					.trim()
					.replace(/^-\s+/, ""),
			)
			.join(" ")
			.trim()
			.replace(/^[|>][-+\d]*\s/, "");
		return parseAllowedTools(value);
	});
}

/** One line about skills that are links: badi does not look behind them. */
export function linkedSkillsLine(names) {
	const shown = names.slice(0, MAX_LINES).map(printable).join(", ");
	const more =
		names.length > MAX_LINES ? ` and ${names.length - MAX_LINES} more` : "";
	return `not managed by badi, their allowed-tools were not checked (symbolic links): ${shown}${more}`;
}

/**
 * The activated skills that pre-approve more than reading without a limit, for
 * `badi doctor`.
 * @returns {true | {status: "pass"|"warn", detail: string[]}}
 */
export function checkSkillGrants(root) {
	const wide = [];
	const unread = [];
	const links = [];
	let byUpdate = false;
	let byHand = false;
	let entries;
	try {
		entries = listProjectDir(root, ACTIVE_REL) ?? [];
	} catch (e) {
		return { status: "warn", detail: [e.message] };
	}
	for (const { name, type } of entries) {
		if (type === "link") links.push(name);
		if (type !== "dir") continue;
		let found;
		try {
			const bytes = readProjectBytes(root, `${ACTIVE_REL}/${name}/SKILL.md`, {
				maxBytes: MAX_SKILL_BYTES,
			});
			found = grantLines(
				(bytes?.toString("utf-8") ?? "").replace(/^\uFEFF/, ""),
			);
		} catch (e) {
			unread.push(`not checked: ${e.message}`);
			continue;
		}
		const tools = declaredTools(found).filter(isBroad);
		if (tools.length === 0) continue;
		const shown = printable(tools.join(", "));
		wide.push(
			`${printable(name)}: ${shown.length > 200 ? `${shown.slice(0, 200)}...` : shown}`,
		);
		if (isOldGrant(name, found)) byUpdate = true;
		else byHand = true;
	}
	const info = links.length > 0 ? [linkedSkillsLine(links)] : [];
	if (wide.length + unread.length === 0) {
		return info.length === 0 ? true : { status: "pass", detail: info };
	}
	const all = [...wide, ...unread];
	return {
		status: "warn",
		detail: [
			...(wide.length > 0
				? [
						"allowed-tools is a grant: Claude Code runs these tools without asking while the skill is active",
					]
				: []),
			...all.slice(0, MAX_LINES),
			...(all.length > MAX_LINES
				? [`and ${all.length - MAX_LINES} more like these`]
				: []),
			...(byUpdate
				? ["fix: badi update  (narrows the lists an older badi shipped)"]
				: []),
			...(byHand
				? [
						"fix: edit the allowed-tools line of the SKILL.md by hand, unless you want that grant; badi update leaves a customised line alone",
					]
				: []),
			...info,
		],
	};
}
