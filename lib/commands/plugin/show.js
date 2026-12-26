import { chalk, VERSION } from "../../cli.js";
import {
	BADI_DEFAULT_API_VERSION,
	checkApiCompat,
} from "../../data/plugin-manifest.js";
import { projectDir, readProjectText } from "../../project-fs.js";
import {
	PLUGINS,
	pluginsDir,
	requirePluginPath,
	shown,
	shownList,
} from "./_shared.js";

export function runShow(args) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Error: No plugin name specified."));
		console.log("Usage: badi plugin show <name>");
		process.exit(1);
	}
	const cwd = process.cwd();
	const dir = requirePluginPath(pluginsDir(cwd), name);
	const rel = `${PLUGINS}/${name}`;
	// Both throw when the plugin, its manifest or a directory above is a link.
	if (!projectDir(cwd, rel)) {
		console.error(chalk.red(`Plugin '${name}' not found.`));
		process.exit(1);
	}
	const text = readProjectText(cwd, `${rel}/badi-plugin.json`);
	let manifest = null;
	if (text !== null) {
		try {
			manifest = JSON.parse(text);
		} catch (e) {
			console.error(chalk.red(`Manifest parse error: ${shown(e.message)}`));
		}
	}

	console.log(chalk.bold(`Plugin: ${shown(manifest?.name || name)}`));
	if (manifest?.version)
		console.log(chalk.dim(`  Version:     ${shown(manifest.version)}`));
	if (manifest?.description)
		console.log(chalk.dim(`  Description: ${shown(manifest.description)}`));
	console.log(chalk.dim(`  Path:        ${dir}`));

	if (manifest?.badi?.apiVersion) {
		const compat = checkApiCompat(manifest, VERSION);
		const tag = compat.ok
			? chalk.green("compatible")
			: chalk.red("INCOMPATIBLE");
		console.log(
			`${chalk.dim(`  apiVersion:  ${shown(manifest.badi.apiVersion)}`)} (${tag})`,
		);
		if (compat.warning) {
			console.log(chalk.yellow(`    ${shown(compat.warning)}`));
		}
	} else if (manifest) {
		console.log(
			chalk.dim(
				`  apiVersion:  (unspecified, ${BADI_DEFAULT_API_VERSION} assumed)`,
			),
		);
	}
	const dependsOn = shownList(manifest?.badi?.dependsOn);
	if (dependsOn.length) {
		console.log(chalk.dim(`  dependsOn:   ${dependsOn.join(", ")}`));
	}
	console.log("");

	const agents = shownList(manifest?.agents);
	const commands = shownList(manifest?.commands);
	const hooks = shownList(manifest?.hooks);
	const skillCount = manifest?.skills ? Object.keys(manifest.skills).length : 0;

	console.log(chalk.bold("Contents:"));
	console.log(`  ${chalk.cyan("Agents")}:  ${agents.length}`);
	for (const a of agents) console.log(`    - ${a}`);
	console.log(`  ${chalk.cyan("Commands")}: ${commands.length}`);
	for (const c of commands) console.log(`    - ${c}`);
	console.log(`  ${chalk.cyan("Hooks")}: ${hooks.length}`);
	for (const h of hooks) console.log(`    - ${h}`);
	console.log(`  ${chalk.cyan("Skills")}: ${skillCount}`);
	if (manifest?.skills) {
		for (const [cat, items] of Object.entries(manifest.skills)) {
			const count = Array.isArray(items) ? items.length : 0;
			console.log(`    - ${shown(cat)} (${count})`);
		}
	}
	if (!manifest) {
		console.log(chalk.yellow("  badi-plugin.json not found"));
	}
}
