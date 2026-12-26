import { chalk } from "../../cli.js";
import {
	projectEntry,
	removeProjectFile,
	removeProjectTree,
} from "../../project-fs.js";
import { PLUGINS, pluginsDir, requirePluginPath } from "./_shared.js";

export function runRemove(args) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Error: No plugin name specified."));
		process.exit(1);
	}
	const cwd = process.cwd();
	requirePluginPath(pluginsDir(cwd), name);
	const rel = `${PLUGINS}/${name}`;
	// Throws when .claude or .claude/plugins is a link: the directory of that
	// name would be somebody else's.
	const entry = projectEntry(cwd, rel);
	if (!entry) {
		console.error(chalk.red(`Plugin '${name}' not found.`));
		process.exit(1);
	}
	// A linked plugin (a working copy elsewhere): only the link is ours to delete.
	if (entry === "dir") removeProjectTree(cwd, rel);
	else removeProjectFile(cwd, rel);
	console.log(chalk.green(`Plugin '${name}' removed successfully.`));
}
