import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chalk, showBanner } from "../cli.js";
import {
	listTranscriptFiles,
	parseSession,
} from "../data/transcript-reader.js";
import { countFiles } from "../helpers.js";
import {
	listProjectDir,
	ProjectFsError,
	printable,
	readProjectText,
} from "../project-fs.js";

// The names in <target>/.claude/<dir> that `keep` accepts, and those of the
// symbolic links there. The directory is
// repository content: when it, or .claude, is a symbolic link the listing says
// so and stays empty instead of showing what the link points at.
function listComponents(target, dir, keep) {
	if (!existsSync(target)) return { names: [], links: [], problem: null };
	try {
		const entries = listProjectDir(target, `.claude/${dir}`) ?? [];
		const names = (list) => list.map((e) => e.name);
		return {
			names: names(entries.filter(keep)),
			links: names(entries.filter((e) => e.type === "link")),
			problem: null,
		};
	} catch (e) {
		if (!(e instanceof ProjectFsError)) throw e;
		return { names: [], links: [], problem: e.message };
	}
}

function printHeading(title, problem) {
	console.log(chalk.bold(title));
	if (problem) console.log(`  ${chalk.yellow("!")} ${problem}`);
}

// Linked directories are not listed as components, but they are there: Claude
// Code loads a linked skill. The same note as in `badi skills list`.
function printLinks(target, dir, links) {
	for (const name of links) {
		const kind = existsSync(join(target, ".claude", dir, name))
			? "link"
			: "dangling link";
		console.log(
			`  ${chalk.yellow("~")} ${printable(name)} ${chalk.dim(`(${kind}, not managed by badi)`)}`,
		);
	}
}

const isMarkdown = (e) => e.name.endsWith(".md");
const isDir = (e) => e.type === "dir";

function renderMcpUsage() {
	const files = listTranscriptFiles();
	if (files.length === 0) {
		console.log(chalk.dim("  No transcripts found in ~/.claude/projects/."));
		return;
	}
	const agg = {};
	let sessionsWithMcp = 0;
	let totalSessions = 0;
	for (const f of files) {
		const s = parseSession(f.path);
		if (!s) continue;
		totalSessions++;
		const keys = Object.keys(s.mcpToolCounts);
		if (keys.length > 0) sessionsWithMcp++;
		for (const [k, v] of Object.entries(s.mcpToolCounts)) {
			// "mcp__servername__toolname" format — extract the server name
			const m = k.match(/^mcp__([^_]+(?:_[^_]+)*?)__/);
			const server = m ? m[1] : k;
			agg[server] = agg[server] || { calls: 0, tools: new Set() };
			agg[server].calls += v;
			agg[server].tools.add(k);
		}
	}
	const rows = Object.entries(agg).sort((a, b) => b[1].calls - a[1].calls);
	if (rows.length === 0) {
		console.log(chalk.dim("  No MCP tool usage."));
		return;
	}
	const maxLabel = Math.max(...rows.map(([k]) => k.length));
	for (const [server, info] of rows) {
		console.log(
			`  ${chalk.magenta("⚙")} ${server.padEnd(maxLabel)}  ${chalk.yellow(String(info.calls).padStart(5))} calls  ${chalk.dim(`${info.tools.size} tool`)}`,
		);
	}
	console.log("");
	console.log(
		chalk.dim(`  ${sessionsWithMcp}/${totalSessions} sessions use MCP`),
	);
}

export function runList(args, { showHelp }) {
	let showAgents = false;
	let showCommands = false;
	let showHooks = false;
	let showSkills = false;
	let showMcp = false;
	let target = process.cwd();

	for (let i = 0; i < args.length; i++) {
		switch (args[i]) {
			case "--agents":
				showAgents = true;
				break;
			case "--commands":
				showCommands = true;
				break;
			case "--hooks":
				showHooks = true;
				break;
			case "--skills":
				showSkills = true;
				break;
			case "--mcp":
				showMcp = true;
				break;
			case "--target":
				target = resolve(args[++i] || ".");
				break;
			case "--help":
			case "-h":
				showHelp();
				return;
		}
	}

	const showAll =
		!showAgents && !showCommands && !showHooks && !showSkills && !showMcp;
	const claudeDir = join(target, ".claude");

	showBanner();

	if (showAll || showAgents) {
		const { names: agents, problem } = listComponents(
			target,
			"agents",
			isMarkdown,
		);
		printHeading(`Agents (${agents.length}):`, problem);
		for (const a of agents) {
			console.log(`  ${chalk.cyan("-")} ${printable(a)}`);
		}
		console.log("");
	}

	if (showAll || showCommands) {
		const { names: commands, problem } = listComponents(
			target,
			"commands",
			isMarkdown,
		);
		printHeading(`Commands (${commands.length}):`, problem);
		for (const c of commands) {
			console.log(`  ${chalk.cyan("/")} ${printable(c)}`);
		}
		console.log("");
	}

	if (showAll || showHooks) {
		// Hooks are Node .mjs (migrated from .sh). Keep .sh for legacy installs,
		// and skip _-prefixed shared helpers (e.g. _util.mjs), which are not hooks.
		const { names: hooks, problem } = listComponents(
			target,
			"hooks",
			({ name }) =>
				!name.startsWith("_") &&
				(name.endsWith(".mjs") || name.endsWith(".sh")),
		);
		printHeading(`Hooks (${hooks.length}):`, problem);
		for (const h of hooks) {
			console.log(`  ${chalk.cyan("*")} ${printable(h)}`);
		}
		console.log("");
	}

	if (showAll || showSkills) {
		const skillsDir = join(claudeDir, "skills");
		const {
			names: categories,
			links,
			problem,
		} = listComponents(target, "skills", isDir);
		const totalSkills = categories.reduce((sum, cat) => {
			return sum + countFiles(join(skillsDir, cat), ".md");
		}, 0);
		printHeading(
			`Skill Categories (${categories.length} categories, ${totalSkills} skills):`,
			problem,
		);
		for (const cat of categories) {
			const count = countFiles(join(skillsDir, cat), ".md");
			console.log(`  ${chalk.cyan("-")} ${printable(cat)} (${count} skill)`);
		}
		printLinks(target, "skills", links);
		console.log("");
	}

	if (showMcp) {
		console.log(chalk.bold("MCP Server Usage (transcript-based):"));
		renderMcpUsage();
		console.log("");
		return;
	}

	if (existsSync(join(claudeDir, "plugins"))) {
		const {
			names: plugins,
			links,
			problem,
		} = listComponents(target, "plugins", isDir);
		if (plugins.length > 0 || links.length > 0 || problem || showAll) {
			printHeading(`Plugins (${plugins.length}):`, problem);
			for (const p of plugins) {
				let label = p;
				try {
					const text = readProjectText(
						target,
						`.claude/plugins/${p}/badi-plugin.json`,
					);
					if (text !== null) {
						const manifest = JSON.parse(text);
						label = `${manifest.name || p} v${manifest.version || "?"}`;
					}
				} catch {
					// A manifest that is a link or not JSON: the directory name stands.
				}
				console.log(`  ${chalk.magenta("+")} ${printable(label)}`);
			}
			printLinks(target, "plugins", links);
			console.log("");
		}
	}
}
