import { chalk } from "../../cli.js";
import { topoSort } from "../../data/plugin-manifest.js";
import { loadAllPluginManifests, shown, shownList } from "./_shared.js";

export function runGraph() {
	const { manifests: plugins, problems } = loadAllPluginManifests(
		process.cwd(),
	);
	for (const problem of problems) {
		console.error(`${chalk.yellow("!")} ${problem}`);
	}
	if (plugins.length === 0) {
		console.log(chalk.dim("No plugins installed."));
		return;
	}
	let sorted;
	try {
		sorted = topoSort(plugins);
	} catch (e) {
		console.error(chalk.red(shown(e.message)));
		process.exit(1);
	}
	console.log(chalk.bold("Plugin Dependency Tree (load order):"));
	console.log("");
	for (let i = 0; i < sorted.length; i++) {
		const p = sorted[i];
		const deps = shownList(p.badi?.dependsOn);
		const arrow = deps.length ? chalk.dim(` ← ${deps.join(", ")}`) : "";
		const isLast = i === sorted.length - 1;
		const branch = isLast ? "└─" : "├─";
		console.log(
			`  ${branch} ${shown(p.name)} ${chalk.dim(`v${shown(p.version || "?")}`)}${arrow}`,
		);
	}
}
