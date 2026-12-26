import { chalk } from "../../cli.js";
import { readPlugins, shown } from "./_shared.js";

export function runList() {
	const plugins = readPlugins(process.cwd());
	if (plugins.length === 0) {
		console.log(chalk.dim("No plugins installed."));
		return;
	}
	console.log(chalk.bold(`Installed Plugins (${plugins.length}):`));
	for (const { name, manifest, problem } of plugins) {
		const label = manifest
			? `${shown(manifest.name || name)} v${shown(manifest.version || "?")} - ${shown(manifest.description || "")}`
			: shown(name);
		console.log(`  ${chalk.magenta("+")} ${label}`);
		if (problem) console.log(`    ${chalk.yellow("!")} ${problem}`);
	}
}
