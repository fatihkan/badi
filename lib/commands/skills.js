// Badi skills command — opt-in skill management.
//
// .claude/skills-vault/  → all skills (Claude Code does not load them)
// .claude/skills/        → user selection (Claude Code loads them)
//
// To save tokens: installed skills start at 0, the user selects.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chalk } from "../cli.js";
import {
	hookCommand,
	hookTimeout,
	isSkillRouter,
	readSettings,
	SETTINGS_REL,
	surveyHooks,
} from "../harnesses/_hook-wiring.js";
import {
	copyWithinProject,
	listProjectDir,
	printable,
	projectDir,
	projectEntry,
	readProjectText,
	removeProjectTree,
	writeProjectFile,
} from "../project-fs.js";
import {
	buildContextInjection,
	buildSkillIndex,
	routePrompt,
} from "../skills-router.js";
import { detectStack } from "../stack-detector.js";

// Legitimate name format for skill categories. Blocks path-traversal
// attacks: contains no '../', '/', '\', '.'.
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

export function isValidSkillName(name) {
	return typeof name === "string" && SKILL_NAME_RE.test(name);
}

/** The skill directories below `rel`; throws when `rel` is itself a link. */
function listSkillCategories(target, rel) {
	return (listProjectDir(target, rel) ?? [])
		.filter((entry) => entry.type === "dir")
		.map((entry) => entry.name);
}

/**
 * The entries of .claude/skills that are symbolic links, name -> description.
 * Other installers put them there and Claude Code loads what they point to.
 * badi only names them: it never looks at, changes or removes the target.
 */
function listLinkedSkills(target) {
	const entries = listProjectDir(target, ACTIVE_REL) ?? [];
	return new Map(
		entries
			.filter((entry) => entry.type === "link")
			.map(({ name }) => {
				const reached = existsSync(join(target, ACTIVE_REL, name));
				return [name, reached ? "link" : "dangling link"];
			}),
	);
}

const linkNote = (kind) => `(${kind}, not managed by badi)`;

function printLinks(links, text) {
	if (links.size === 0) return;
	console.log(chalk.dim(text));
	for (const [name, kind] of links) {
		console.log(
			`  ${chalk.yellow("~")} ${printable(name)} ${chalk.dim(linkNote(kind))}`,
		);
	}
}

function isInVault(target, name) {
	if (!isValidSkillName(name)) return false;
	// A link is refused with its reason when it is copied.
	return ["dir", "link"].includes(projectEntry(target, `${VAULT_REL}/${name}`));
}

function readSkillDescription(target, name) {
	try {
		const content = readProjectText(target, `${VAULT_REL}/${name}/SKILL.md`);
		if (content === null) return null;
		const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---/);
		if (!fmMatch) return null;
		const desc = fmMatch[1].match(/^description:\s*(.+)$/m);
		return desc ? desc[1].trim().replace(/^["']|["']$/g, "") : null;
	} catch {
		return null;
	}
}

function promptChoice(message) {
	return new Promise((resolve) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		rl.question(message, (answer) => {
			rl.close();
			resolve(answer.trim());
		});
	});
}

function parseSelection(input, max) {
	const trimmed = input.trim().toLowerCase();
	if (!trimmed) return { indices: [], action: "cancel" };
	if (trimmed === "all")
		return { indices: [...Array(max).keys()], action: "set" };
	if (trimmed === "none" || trimmed === "clear")
		return { indices: [], action: "set" };

	const tokens = trimmed.split(/[,\s]+/).filter(Boolean);
	const indices = new Set();
	for (const tok of tokens) {
		const range = tok.match(/^(\d+)-(\d+)$/);
		if (range) {
			const a = Number.parseInt(range[1], 10);
			const b = Number.parseInt(range[2], 10);
			if (a >= 1 && b >= a && b <= max) {
				for (let i = a; i <= b; i++) indices.add(i - 1);
			}
		} else {
			const n = Number.parseInt(tok, 10);
			if (n >= 1 && n <= max) indices.add(n - 1);
		}
	}
	return { indices: [...indices].sort((a, b) => a - b), action: "set" };
}

// Both directories belong to the project, which may be a fresh clone with
// symbolic links in it. Copies and deletes go through lib/project-fs.js: a
// linked .claude/skills (or .claude) is refused instead of followed.
const VAULT_REL = ".claude/skills-vault";
const ACTIVE_REL = ".claude/skills";

/** The files of a skill, relative to its directory. */
function skillFiles(target, dirRel, below = "") {
	return listProjectDir(target, dirRel).flatMap(({ name, type }) => {
		const rel = `${dirRel}/${name}`;
		if (type === "dir") return skillFiles(target, rel, `${below}${name}/`);
		if (type === "file") return [`${below}${name}`];
		throw new Error(
			`${rel} is ${type === "link" ? "a symbolic link" : "not a regular file"}; the skill was not copied`,
		);
	});
}

function copySkill(target, name) {
	if (!isValidSkillName(name)) {
		throw new Error(`Invalid skill name: ${name}`);
	}
	const from = `${VAULT_REL}/${name}`;
	const to = `${ACTIVE_REL}/${name}`;
	if (projectEntry(target, from) === null) {
		throw new Error(`Not found in vault: ${name}`);
	}
	if (projectEntry(target, to) !== null) {
		return { added: false };
	}
	// Listed in full before the first copy, so a refusal leaves nothing behind.
	const files = skillFiles(target, from);
	projectDir(target, to, { create: true });
	for (const file of files) {
		copyWithinProject(target, `${from}/${file}`, `${to}/${file}`, {
			ifExists: "refuse",
		});
	}
	return { added: true };
}

function removeSkill(target, name) {
	if (!isValidSkillName(name)) {
		throw new Error(`Invalid skill name: ${name}`);
	}
	return { removed: removeProjectTree(target, `${ACTIVE_REL}/${name}`) };
}

// Before anything is copied or deleted, not half way through a list of names.
function ensureActiveDir(target) {
	projectDir(target, ACTIVE_REL, { create: true });
}

/** The mark in front of a skill of the vault, and what follows its name. */
function skillState(name, activeSet, links) {
	if (links.has(name)) {
		return { marker: chalk.yellow("[~]"), note: linkNote(links.get(name)) };
	}
	return {
		marker: activeSet.has(name) ? chalk.green("[v]") : chalk.dim("[ ]"),
		note: "",
	};
}

function printStatusTable({ vaultList, activeSet, links }) {
	const total = vaultList.length;
	const active = activeSet.size;
	console.log(chalk.bold(`Skills status: ${active}/${total} active`));
	console.log("");
	const W = 22;
	for (let i = 0; i < vaultList.length; i++) {
		const name = vaultList[i];
		const { marker, note } = skillState(name, activeSet, links);
		const num = String(i + 1).padStart(2, " ");
		console.log(
			`  ${marker} ${chalk.cyan(num)}) ${printable(name).padEnd(W)}${chalk.dim(note)}`,
		);
	}
	console.log("");
	const others = new Map([...links].filter(([n]) => !vaultList.includes(n)));
	printLinks(others, "Also in .claude/skills:");
	if (others.size > 0) console.log("");
}

function summarizeDetection(result, vaultList) {
	const vaultSet = new Set(vaultList);
	const proposedSet = new Set();
	for (const s of result.skills) {
		if (vaultSet.has(s)) proposedSet.add(s);
	}
	return { proposedSet };
}

function printDetectResult(result, vaultList, activeSet, links) {
	const { proposedSet } = summarizeDetection(result, vaultList);
	console.log(
		chalk.bold(`Stack detected: ${result.technologies.length} technologies`),
	);
	console.log("");
	if (result.technologies.length === 0) {
		console.log(
			chalk.dim(
				"  (no match — package.json/configFile/manifest files are scanned)",
			),
		);
		return;
	}
	for (const t of result.technologies) {
		const skillTxt = t.skills.length
			? chalk.dim(`→ ${t.skills.join(", ")}`)
			: chalk.dim("→ (no skill)");
		console.log(
			`  ${chalk.green("✓")} ${chalk.cyan(t.name.padEnd(18))} ${chalk.dim(`[${t.source}]`)}  ${skillTxt}`,
		);
	}
	console.log("");
	console.log(chalk.bold(`Suggested skill categories: ${proposedSet.size}`));
	const sorted = [...proposedSet].sort();
	for (const name of sorted) {
		const isActive = activeSet.has(name);
		const marker = isActive ? chalk.green("[v]") : chalk.yellow("[ ]");
		const tag = links.has(name)
			? chalk.dim(linkNote(links.get(name)))
			: isActive
				? chalk.dim("(already active)")
				: chalk.dim("(not active)");
		console.log(`  ${marker} ${chalk.cyan(name.padEnd(20))} ${tag}`);
	}
	const inactive = sorted.filter((n) => !activeSet.has(n) && !links.has(n));
	if (inactive.length > 0) {
		console.log("");
		console.log(
			chalk.dim(
				`To activate: badi skills auto-install  (or individually: badi skills add ${inactive.join(" ")})`,
			),
		);
	}
}

async function runAutoInstall({
	target,
	vaultList,
	activeSet,
	links,
	autoYes,
	dryRun,
}) {
	const result = detectStack(target);
	const { proposedSet } = summarizeDetection(result, vaultList);

	if (result.technologies.length === 0) {
		console.log(chalk.dim("No stack detected — no changes."));
		return;
	}

	if (proposedSet.size === 0) {
		console.log(
			chalk.yellow(
				"No suitable skill category in the vault for the detected technologies.",
			),
		);
		console.log(
			chalk.dim("(no match in stack-map.js or the category was removed)"),
		);
		return;
	}

	const missing = [...proposedSet].filter((s) => !activeSet.has(s)).sort();
	const toAdd = missing.filter((s) => !links.has(s));
	printLinks(
		new Map(missing.filter((s) => links.has(s)).map((s) => [s, links.get(s)])),
		"Suggested, but there as links, which are left alone:",
	);
	if (toAdd.length === 0) {
		console.log(
			missing.length > 0
				? chalk.dim("Nothing else to add. No changes.")
				: chalk.green("✓ All suggested skills are already active. No changes."),
		);
		return;
	}

	console.log(
		chalk.bold(`Stack detected: ${result.technologies.length} technologies`),
	);
	for (const t of result.technologies) {
		console.log(
			`  ${chalk.green("✓")} ${t.name} ${chalk.dim(`[${t.source}]`)}`,
		);
	}
	console.log("");
	console.log(chalk.bold(`Skills to add (${toAdd.length}):`));
	for (const name of toAdd) {
		console.log(`  ${chalk.yellow("+")} ${chalk.cyan(name)}`);
	}
	console.log("");

	if (dryRun) {
		console.log(chalk.dim("--dry-run active: nothing written to disk."));
		return;
	}

	if (!autoYes) {
		if (!process.stdin.isTTY) {
			console.error(
				chalk.red(
					"Non-TTY: cannot get confirmation. Use --yes or run in a TTY.",
				),
			);
			process.exitCode = 1;
			return;
		}
		const ans = await promptChoice(`Activate ${toAdd.length} skills? [y/N] `);
		if (!/^(y|yes)$/i.test(ans)) {
			console.log(chalk.dim("Cancelled."));
			return;
		}
	}

	ensureActiveDir(target);
	let added = 0;
	let refused = 0;
	for (const name of toAdd) {
		try {
			const r = copySkill(target, name);
			if (r.added) {
				console.log(`  ${chalk.green("+")} ${name}`);
				added++;
			}
		} catch (err) {
			console.error(chalk.red(`  ! ${name}: ${err.message}`));
			refused++;
		}
	}
	console.log("");
	console.log(
		`${chalk.green(added)} added, total active: ${activeSet.size + added}/${vaultList.length}`,
	);
	if (refused > 0) {
		console.error(chalk.red(`${refused} could not be added.`));
		process.exitCode = 1;
	}
}

function showHelp() {
	console.log(chalk.bold("Skills Management (Opt-in):"));
	console.log(
		"  badi skills                     Status table + interactive selection",
	);
	console.log("  badi skills available           List all skills in the vault");
	console.log("  badi skills list                List active skills");
	console.log("  badi skills add <name...>       Activate one or more skills");
	console.log("  badi skills remove <name...>    Remove an active skill");
	console.log("  badi skills clear               Reset all active skills");
	console.log("  badi skills reset               Same as clear");
	console.log("");
	console.log(chalk.bold("Stack-aware install (v1.24+):"));
	console.log(
		"  badi skills detect              Scan the project, list matching skills (read-only)",
	);
	console.log(
		"  badi skills auto-install        Detect + interactive confirmation + activate skills",
	);
	console.log(
		"    --yes / -y                    Activate matches without asking for confirmation",
	);
	console.log("    --dry-run                     Show only, don't touch disk");
	console.log("");
	console.log(chalk.bold("Auto-router (v1.20+):"));
	console.log(
		'  badi skills route "<prompt>"    Prompt → score matching skills',
	);
	console.log("  badi skills route < file.txt    Read prompt from stdin");
	console.log(
		"  badi skills auto on             Enable the UserPromptSubmit hook",
	);
	console.log("  badi skills auto off            Remove the hook");
	console.log("  badi skills auto status         Show hook status");
	console.log("");
	console.log(chalk.bold("Route command flags:"));
	console.log("    --top N                       Top N matches (default: 3)");
	console.log(
		"    --inject                      Write matches as SKILL.md body (for the hook)",
	);
	console.log(
		"    --json                        JSON output (matched/contextLength)",
	);
	console.log("");
	console.log(chalk.dim("Example:"));
	console.log(chalk.dim("  badi skills add seo marketing security"));
	console.log(chalk.dim('  badi skills route "write an Instagram post"'));
	console.log(chalk.dim('  badi skills route "expo eas build" --top 5'));
	console.log(chalk.dim('  echo "react bug" | badi skills route --inject'));
	console.log(
		chalk.dim("  badi skills auto on   # auto route before every prompt"),
	);
	console.log("");
	console.log(chalk.bold("Categories (v1.27):"));
	console.log(
		chalk.dim(
			"  26 general + 25 pentest-* + 12 expo-* = 63 categories (opt-in vault).",
		),
	);
	console.log(
		chalk.dim(
			"  pentest-*: advisory/defensive, authorized-engagement discipline.",
		),
	);
	console.log(
		chalk.dim(
			"  expo-*:    React Native + cross-platform mobile dev lifecycle.",
		),
	);
	console.log(
		chalk.dim("  To see a family: badi skills available | grep <prefix>"),
	);
}

export async function runSkills(args) {
	const target = process.cwd();
	const vault = join(target, VAULT_REL);
	const sub = args[0];

	if (sub === "--help" || sub === "-h") {
		showHelp();
		return;
	}

	if (projectEntry(target, VAULT_REL) === null) {
		console.error(chalk.red(`skills-vault not found: ${vault}`));
		console.log(
			chalk.dim("Run 'badi update' first to refresh the installation."),
		);
		process.exit(1);
	}

	// Listed only by the subcommands that need them: a linked directory is
	// refused, and that must not keep `auto off` or `remove` from working.
	const inVault = () => listSkillCategories(target, VAULT_REL);
	const activated = () => new Set(listSkillCategories(target, ACTIVE_REL));

	switch (sub) {
		case undefined: {
			const vaultList = inVault();
			const activeSet = activated();
			const links = listLinkedSkills(target);
			// Interactive mode (TTY) or table only (non-TTY)
			printStatusTable({ vaultList, activeSet, links });

			if (!process.stdin.isTTY) {
				console.log(chalk.dim("Interaction requires a TTY. Use a subcommand:"));
				console.log(
					chalk.dim("  badi skills add <name>   |   badi skills clear"),
				);
				return;
			}

			console.log(chalk.bold("Select skills to activate:"));
			console.log(
				chalk.dim(
					"  Number/range (1,3,5-7), 'all', 'none' (reset) or Enter = cancel",
				),
			);
			const ans = await promptChoice("> ");
			if (!ans) {
				console.log(chalk.dim("Cancelled, no changes."));
				return;
			}
			const { indices, action } = parseSelection(ans, vaultList.length);
			if (action === "cancel") {
				console.log(chalk.dim("Cancelled."));
				return;
			}

			ensureActiveDir(target);
			// Set semantics: selected become active, unselected are removed
			const targetNames = new Set(indices.map((i) => vaultList[i]));
			let added = 0;
			let removed = 0;
			for (const name of vaultList) {
				const wantActive = targetNames.has(name);
				const isActive = activeSet.has(name);
				if (wantActive && links.has(name)) {
					targetNames.delete(name);
					console.log(
						`  ${chalk.dim("=")} ${name} ${chalk.dim(`${linkNote(links.get(name))}: left alone`)}`,
					);
				} else if (wantActive && !isActive) {
					copySkill(target, name);
					added++;
				} else if (!wantActive && isActive) {
					removeSkill(target, name);
					removed++;
				}
			}
			console.log("");
			console.log(
				`${chalk.green(`+${added}`)} added  ${chalk.yellow(`-${removed}`)} removed  ${chalk.cyan(targetNames.size)} active`,
			);
			break;
		}

		case "available": {
			const vaultList = inVault();
			const activeSet = activated();
			const links = listLinkedSkills(target);
			console.log(chalk.bold(`Vault (${vaultList.length} skills):`));
			for (const name of vaultList) {
				const desc = readSkillDescription(target, name);
				const { marker, note } = skillState(name, activeSet, links);
				const head = [note, desc ? printable(desc.slice(0, 70)) : ""]
					.filter(Boolean)
					.join(" ");
				console.log(
					`  ${marker} ${chalk.cyan(printable(name).padEnd(20))} ${chalk.dim(head)}`,
				);
			}
			break;
		}

		case "list": {
			const activeList = [...activated()].sort();
			const links = listLinkedSkills(target);
			console.log(chalk.bold(`Active skills (${activeList.length}):`));
			if (activeList.length === 0) {
				console.log(chalk.dim("  (none — select with 'badi skills')"));
			}
			for (const name of activeList) {
				console.log(`  ${chalk.green("v")} ${printable(name)}`);
			}
			printLinks(links, "Also in .claude/skills:");
			break;
		}

		case "add": {
			const names = args.slice(1).filter(Boolean);
			if (names.length === 0) {
				console.error(chalk.red("Error: at least one skill name required."));
				console.log(chalk.dim("Example: badi skills add seo marketing"));
				process.exit(1);
			}
			ensureActiveDir(target);
			const links = listLinkedSkills(target);
			let added = 0;
			let skipped = 0;
			for (const name of names) {
				if (!isInVault(target, name)) {
					console.error(chalk.red(`Not found in vault: ${name}`));
					console.log(chalk.dim("See the list with 'badi skills available'."));
					process.exit(1);
				}
				const r = copySkill(target, name);
				if (r.added) {
					console.log(`  ${chalk.green("+")} ${name}`);
					added++;
				} else {
					const why = links.has(name)
						? `(exists as a ${links.get(name)}, not managed by badi: left alone)`
						: "(already active)";
					console.log(`  ${chalk.dim("=")} ${name} ${chalk.dim(why)}`);
					skipped++;
				}
			}
			console.log("");
			console.log(
				`${chalk.green(added)} added, ${chalk.yellow(skipped)} skipped.`,
			);
			break;
		}

		case "remove":
		case "rm": {
			const names = args.slice(1).filter(Boolean);
			if (names.length === 0) {
				console.error(chalk.red("Error: at least one skill name required."));
				console.log(chalk.dim("Example: badi skills remove seo"));
				process.exit(1);
			}
			ensureActiveDir(target);
			const links = listLinkedSkills(target);
			let removed = 0;
			let missing = 0;
			for (const name of names) {
				const r = removeSkill(target, name);
				if (r.removed) {
					const what = links.has(name)
						? ` ${chalk.dim("(only the link; what it points to is untouched)")}`
						: "";
					console.log(`  ${chalk.yellow("-")} ${name}${what}`);
					removed++;
				} else {
					console.log(
						`  ${chalk.dim("=")} ${name} ${chalk.dim("(already inactive)")}`,
					);
					missing++;
				}
			}
			console.log("");
			console.log(
				`${chalk.yellow(removed)} removed, ${chalk.dim(missing)} skipped.`,
			);
			break;
		}

		case "route": {
			const promptArgs = args.slice(1);
			let inject = false;
			let json = false;
			let topN = 3;
			const promptParts = [];
			for (let i = 0; i < promptArgs.length; i++) {
				const a = promptArgs[i];
				if (a === "--inject") inject = true;
				else if (a === "--json") json = true;
				else if (a === "--top")
					topN = Math.max(1, Number.parseInt(promptArgs[++i], 10) || 3);
				else promptParts.push(a);
			}
			let prompt = promptParts.join(" ").trim();
			if (!prompt) {
				// Read stdin if no arg
				try {
					const { readFileSync: r } = await import("node:fs");
					prompt = r(0, "utf-8").trim();
				} catch {
					/* ignore */
				}
			}
			if (!prompt) {
				console.error(chalk.red("Error: prompt required (arg or stdin)."));
				console.log(
					chalk.dim('Example: badi skills route "write meta tags for SEO"'),
				);
				process.exit(1);
			}

			const index = buildSkillIndex(vault);
			const matched = routePrompt(prompt, index, { top: topN });

			if (inject) {
				const blob = buildContextInjection(matched, index);
				if (json) {
					console.log(
						JSON.stringify({ matched, contextLength: blob.length }, null, 2),
					);
				} else {
					process.stdout.write(blob);
				}
				return;
			}
			if (json) {
				console.log(JSON.stringify({ prompt, matched }, null, 2));
				return;
			}
			console.log(
				chalk.bold(
					`Prompt: "${prompt.slice(0, 80)}${prompt.length > 80 ? "…" : ""}"`,
				),
			);
			console.log("");
			if (matched.length === 0) {
				console.log(
					chalk.dim(
						"(no matching skill — see the list with 'badi skills available')",
					),
				);
				return;
			}
			console.log(chalk.bold(`Matching skills (${matched.length}):`));
			for (const m of matched) {
				const trigText = m.matched.triggers.length
					? chalk.cyan(`triggers: ${m.matched.triggers.join(", ")}`)
					: "";
				const descText = m.matched.description.length
					? chalk.dim(`desc: ${m.matched.description.join(", ")}`)
					: "";
				console.log(
					`  ${chalk.bold(m.name.padEnd(20))} ${chalk.green(`score ${m.score}`.padEnd(10))} ${trigText} ${descText}`,
				);
			}
			break;
		}

		case "auto": {
			const onOff = args[1];
			const file = readSettings(target, SETTINGS_REL);
			if (file.state === "error") {
				console.error(chalk.red(`${SETTINGS_REL} ${file.reason}`));
				process.exit(1);
			}
			const settings = file.settings ?? {};
			settings.hooks = settings.hooks || {};
			settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit || [];
			if (!Array.isArray(settings.hooks.UserPromptSubmit)) {
				console.error(
					chalk.red(`${SETTINGS_REL}: hooks.UserPromptSubmit is not a list`),
				);
				process.exit(1);
			}
			const save = () =>
				writeProjectFile(
					target,
					SETTINGS_REL,
					`${JSON.stringify(settings, null, 2)}\n`,
				);

			const HOOK_ENTRY = {
				matcher: "",
				hooks: [
					{
						type: "command",
						command: hookCommand("skill-router"),
						timeout: hookTimeout("skill-router"),
					},
				],
			};

			// In any form badi ever wrote, the .sh one (v1.20 to v1.33.0) included.
			const routers = surveyHooks(settings).filter(
				(h) => h.event === "UserPromptSubmit" && isSkillRouter(h),
			);
			const hasEntry = routers.length > 0;
			// "other" is an anchored command in another spelling: it runs.
			const outdated =
				hasEntry &&
				!routers.some((h) => h.kind === "current" || h.kind === "other");
			const printOutdated = () =>
				console.log(
					chalk.yellow(
						"Registered in an old form that does not run the current hook. To fix it: badi update",
					),
				);

			if (onOff === "on") {
				if (hasEntry) {
					if (outdated) printOutdated();
					else console.log(chalk.dim("Auto-router already active."));
					return;
				}
				settings.hooks.UserPromptSubmit.push(HOOK_ENTRY);
				save();
				console.log(chalk.green("✓ Auto-router enabled"));
				console.log(
					chalk.dim(
						"The vault is scanned before every prompt, matching skills are injected into the context.",
					),
				);
				console.log(chalk.dim("To disable: badi skills auto off"));
			} else if (onOff === "off") {
				if (!hasEntry) {
					console.log(chalk.dim("Auto-router already disabled."));
					return;
				}
				// Only the router goes; other hooks of the same group stay.
				const drop = new Set(routers.map((h) => h.hook));
				const touched = new Set(routers.map((h) => h.group));
				settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit.map(
					(entry, i) =>
						touched.has(i)
							? { ...entry, hooks: entry.hooks.filter((h) => !drop.has(h)) }
							: entry,
				).filter((entry, i) => !touched.has(i) || entry.hooks.length > 0);
				if (settings.hooks.UserPromptSubmit.length === 0) {
					delete settings.hooks.UserPromptSubmit;
				}
				save();
				console.log(chalk.yellow("✓ Auto-router disabled"));
			} else if (!onOff || onOff === "status") {
				console.log(
					chalk.bold(
						`Auto-router: ${hasEntry ? chalk.green("ACTIVE") : chalk.dim("disabled")}`,
					),
				);
				if (outdated) printOutdated();
				console.log(chalk.dim("To enable:   badi skills auto on"));
				console.log(chalk.dim("To disable:  badi skills auto off"));
			} else {
				console.error(chalk.red(`Unknown: ${onOff}. Use: on / off / status`));
				process.exit(1);
			}
			break;
		}

		case "detect": {
			const result = detectStack(target);
			const links = listLinkedSkills(target);
			printDetectResult(result, inVault(), activated(), links);
			break;
		}

		case "auto-install": {
			const flags = args.slice(1);
			const autoYes = flags.includes("--yes") || flags.includes("-y");
			const dryRun = flags.includes("--dry-run");
			await runAutoInstall({
				target,
				vaultList: inVault(),
				activeSet: activated(),
				links: listLinkedSkills(target),
				autoYes,
				dryRun,
			});
			break;
		}

		case "clear":
		case "reset": {
			ensureActiveDir(target);
			const all = [...activated()];
			const names = all.filter(isValidSkillName);
			const foreign = all.filter((name) => !isValidSkillName(name));
			for (const name of names) removeSkill(target, name);
			if (names.length === 0) {
				console.log(chalk.dim("No active skills, nothing to reset."));
			} else {
				console.log(`${chalk.yellow(names.length)} active skills reset.`);
			}
			if (foreign.length > 0) {
				console.log(
					chalk.dim("Left in place, the name is not one badi gives a skill:"),
				);
				for (const name of foreign) {
					console.log(`  ${chalk.yellow("~")} ${printable(name)}`);
				}
			}
			printLinks(listLinkedSkills(target), "Links left in place:");
			if (names.length > 0) {
				console.log(
					chalk.dim(
						"To select again: 'badi skills' or 'badi skills add <name>'",
					),
				);
			}
			break;
		}

		default:
			console.error(chalk.red(`Unknown subcommand: ${sub}`));
			showHelp();
			process.exit(1);
	}
}
