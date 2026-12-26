import { chalk, VERSION } from "../../cli.js";
import {
	checkApiCompat,
	findUnsatisfied,
	validateManifest,
} from "../../data/plugin-manifest.js";
import { loadAllPluginManifests, shown } from "./_shared.js";

export function runDoctor() {
	const { manifests: plugins, problems } = loadAllPluginManifests(
		process.cwd(),
	);
	if (plugins.length === 0 && problems.length === 0) {
		console.log(chalk.dim("No plugins installed."));
		return;
	}
	console.log(chalk.bold(`Plugin Doctor (${plugins.length} plugin):`));
	console.log("");

	let issues = 0;
	for (const problem of problems) {
		console.log(`  ${chalk.red("XX")}  ${problem}`);
		issues++;
	}
	for (const p of plugins) {
		const v = validateManifest(p);
		const c = checkApiCompat(p, VERSION);
		const okMark = v.valid && c.ok ? chalk.green("OK") : chalk.red("XX");
		console.log(
			`  ${okMark}  ${shown(p.name || "(noname)")}  ${chalk.dim(`v${shown(p.version || "?")}`)}`,
		);
		if (!v.valid) {
			for (const e of v.errors) {
				console.log(chalk.red(`       - ${shown(e)}`));
				issues++;
			}
		}
		for (const w of v.warnings) {
			console.log(chalk.yellow(`       - ${shown(w)}`));
		}
		if (!c.ok) {
			console.log(chalk.red(`       - ${shown(c.reason)}`));
			issues++;
		}
		if (c.warning) {
			// A2/B1 fix: unrecognized parseRange format -> doctor emits a warning
			// (the old permissive fallback misleadingly printed "OK").
			console.log(chalk.yellow(`       - ${shown(c.warning)}`));
			issues++;
		}
		if (p.badi?.apiVersion) {
			console.log(
				chalk.dim(
					`       apiVersion: ${shown(p.badi.apiVersion)} (Badi v${VERSION})`,
				),
			);
		}
	}

	const unsat = findUnsatisfied(plugins);
	if (unsat.length) {
		console.log("");
		console.log(chalk.bold("Dependency issues:"));
		for (const u of unsat) {
			console.log(
				chalk.red(
					`  - ${shown(`${u.plugin}: ${u.dep}@${u.requested}`)} ${u.reason === "missing" ? "(not installed)" : `(installed ${shown(u.installed)})`}`,
				),
			);
			issues++;
		}
	}

	console.log("");
	if (issues > 0) {
		console.log(chalk.red(`${issues} issue(s) detected.`));
		process.exit(1);
	}
	console.log(chalk.green("All plugins are healthy."));
}
