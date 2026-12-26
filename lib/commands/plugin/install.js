import { execFileSync } from "node:child_process";
import { chalk, VERSION } from "../../cli.js";
import {
	checkApiCompat,
	validateManifest,
} from "../../data/plugin-manifest.js";
import { npmEnv, withPrivateDir } from "../../private-dir.js";
import {
	projectDir,
	projectEntry,
	readProjectText,
	removeProjectTree,
} from "../../project-fs.js";
import { printableLines } from "../../watchers/printable.js";
import {
	PLUGINS,
	pluginsDir,
	requirePluginPath,
	shown,
	shownList,
} from "./_shared.js";
import { ACCEPTED_SOURCES, absoluteGitSource, parseSource } from "./source.js";

function showAcceptedSources() {
	console.error("Accepted sources:");
	for (const line of ACCEPTED_SOURCES) console.error(`  ${line}`);
}

// Directory name for a source: its last segment without the "badi-plugin-"
// prefix. Covers git URLs (also host:repo.git) and npm names with or without
// a scope; "../x" must not become a path of its own.
function pluginNameFrom(source) {
	const last =
		source
			.split(/[\\/:]/)
			.filter(Boolean)
			.pop() || "";
	return last.replace(/\.git$/, "").replace(/^badi-plugin-/, "");
}

export function runInstall(args) {
	const cwd = process.cwd();
	const source = args[0];

	if (!source) {
		console.error(chalk.red("Error: No plugin source specified."));
		console.log("Usage: badi plugin install <git-url|npm-package>");
		process.exit(1);
	}

	// Argument injection guard (v1.28.1 O1): a source starting with '-' could be
	// interpreted as a flag by git or npm. Reject + `--` separator below.
	if (source.startsWith("-")) {
		console.error(
			chalk.red(`Invalid source: values starting with '-' are not accepted.`),
		);
		showAcceptedSources();
		process.exit(1);
	}

	const pluginName = pluginNameFrom(source);
	// Checked before anything is created, downloaded or cleaned up.
	requirePluginPath(pluginsDir(cwd), pluginName);
	const parsed = parseSource(source);
	if (!parsed) {
		console.error(chalk.red(`Unsupported plugin source: ${shown(source)}`));
		showAcceptedSources();
		process.exit(1);
	}

	const rel = `${PLUGINS}/${pluginName}`;
	// Throws when .claude or .claude/plugins is a link. A dangling link at the
	// name itself counts as installed.
	if (projectEntry(cwd, rel)) {
		console.error(
			chalk.yellow(
				`Plugin '${pluginName}' is already installed. Remove it first.`,
			),
		);
		process.exit(1);
	}

	try {
		if (parsed.type === "git") {
			console.log(chalk.cyan(`Downloading plugin: ${parsed.url}`));
			projectDir(cwd, PLUGINS, { create: true });
			const url = absoluteGitSource(parsed.url, cwd);
			// Not in the project either: a relative entry in PATH would find a git
			// committed there.
			withPrivateDir((dir) =>
				execFileSync(
					"git",
					[
						"clone",
						"--depth",
						"1",
						"--",
						url,
						requirePluginPath(pluginsDir(cwd), pluginName),
					],
					{ stdio: "pipe", cwd: dir },
				),
			);
			removeProjectTree(cwd, `${rel}/.git`);
		} else {
			console.log(chalk.cyan(`Downloading plugin from npm: ${parsed.spec}`));
			const destDir = projectDir(cwd, rel, { create: true });
			// Not in the project: its .npmrc could name another registry and put
			// environment values into the request.
			withPrivateDir((dir) =>
				execFileSync(
					"npm",
					[
						"pack",
						"--ignore-scripts",
						"--pack-destination",
						destDir,
						"--",
						parsed.spec,
					],
					{ stdio: "pipe", cwd: dir, env: npmEnv() },
				),
			);
		}
	} catch (e) {
		console.error(
			chalk.red(`Plugin install failed: ${printableLines(e.message)}`),
		);
		// Nothing was at this name before.
		if (projectEntry(cwd, rel)) removeProjectTree(cwd, rel);
		process.exit(1);
	}
	if (parsed.type === "npm") {
		console.log(
			chalk.yellow(
				`Package stored as a .tgz archive in ${rel}/. badi does not unpack it, so its agents, commands, hooks and skills are not available yet.`,
			),
		);
		console.log(
			chalk.dim(
				"  To use the plugin, move the contents of the archive's package/ folder there yourself, or remove it and install the plugin from its git repository.",
			),
		);
		return;
	}
	console.log(chalk.green(`Plugin '${pluginName}' installed successfully!`));

	// Manifest read-back: validation, apiVersion check, content summary
	let manifestText = null;
	try {
		manifestText = readProjectText(cwd, `${rel}/badi-plugin.json`);
	} catch {
		// a link or a directory: as good as absent
	}
	if (manifestText === null) {
		console.log(
			chalk.yellow(
				"Warning: badi-plugin.json not found. The plugin configuration may be incomplete.",
			),
		);
		return;
	}
	try {
		const manifest = JSON.parse(manifestText);
		const validation = validateManifest(manifest);
		if (!validation.valid) {
			console.log("");
			console.log(chalk.yellow("Manifest validation warnings:"));
			for (const err of validation.errors) {
				console.log(chalk.yellow(`  - ${shown(err)}`));
			}
		}
		const compat = checkApiCompat(manifest, VERSION);
		if (!compat.ok) {
			console.log("");
			console.log(
				chalk.yellow(
					`Warning: Plugin apiVersion='${shown(compat.range)}' may be incompatible with Badi v${VERSION}. Test and report.`,
				),
			);
		}
		if (compat.warning) {
			console.log("");
			console.log(chalk.yellow(`Warning: ${shown(compat.warning)}`));
		}

		console.log("");
		console.log(chalk.bold("Plugin contents:"));
		for (const [label, value] of [
			["Agents", manifest.agents],
			["Commands", manifest.commands],
			["Hooks", manifest.hooks],
			["Skills", manifest.skills && Object.keys(manifest.skills)],
		]) {
			const items = shownList(value);
			if (items.length) console.log(`  ${label}: ${items.join(", ")}`);
		}
		if (manifest.badi?.apiVersion) {
			console.log(
				chalk.dim(`  apiVersion: ${shown(manifest.badi.apiVersion)}`),
			);
		}
		const dependsOn = shownList(manifest.badi?.dependsOn);
		if (dependsOn.length) {
			console.log(chalk.dim(`  dependsOn:  ${dependsOn.join(", ")}`));
		}
	} catch {
		// stay silent if the manifest cannot be read
	}
}
