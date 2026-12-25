import { rmSync, unlinkSync } from "node:fs";
import { chalk } from "../../cli.js";
import { lstatOrNull, pluginsDir, requirePluginPath } from "./_shared.js";

export function runRemove(args) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Error: No plugin name specified."));
		process.exit(1);
	}
	const dir = requirePluginPath(pluginsDir(process.cwd()), name);
	const entry = lstatOrNull(dir);
	if (!entry) {
		console.error(chalk.red(`Plugin '${name}' not found.`));
		process.exit(1);
	}
	// A linked plugin (a working copy elsewhere): only the link is ours to delete.
	if (entry.isSymbolicLink()) unlinkSync(dir);
	else rmSync(dir, { recursive: true });
	console.log(chalk.green(`Plugin '${name}' removed successfully.`));
}
