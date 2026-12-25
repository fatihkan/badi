import { relative, resolve } from "node:path";
import { chalk, showBanner, TEMPLATE_DIR } from "../cli.js";
import { HARNESSES, resolveHarnesses } from "../harnesses/index.js";

const HOOK_WAS = {
	missing: "was missing",
	differs: "differed",
	link: "was a symbolic link",
};

// Hook scripts are replaced even in safe mode, so say which ones and where
// the previous copies went: a local edit must never disappear silently.
function printHooks(hooks, target, dryRun) {
	if (!hooks) return;
	if (hooks.refreshed.length > 0) {
		console.log(
			`  ${chalk.green(hooks.refreshed.length)} hook scripts ${dryRun ? "would be refreshed" : "refreshed"} to match the installed badi:`,
		);
		for (const h of hooks.refreshed) {
			console.log(
				`    ${chalk.yellow("!")} .claude/${h.file} (${HOOK_WAS[h.was] ?? h.was})`,
			);
		}
		if (hooks.backupDir) {
			console.log(
				`  Previous copies ${dryRun ? "would be saved" : "saved"} in: ${relative(target, hooks.backupDir) || hooks.backupDir}`,
			);
			console.log(
				chalk.dim(
					"  (.claude/backups/ keeps the newest 50 files for 7 days at most; copy what you want to keep)",
				),
			);
		}
		for (const note of hooks.notes) {
			console.log(`  ${chalk.yellow("!!")} ${note}`);
		}
	}
	if (hooks.error) {
		const outcome = dryRun
			? "cannot be refreshed"
			: hooks.refreshed.length > 0
				? "were only partly refreshed"
				: "were NOT refreshed";
		console.log(`  ${chalk.red("XX")} Hook scripts ${outcome}: ${hooks.error}`);
	}
}

function printResult(harness, result, { force, dryRun, target }) {
	console.log("");
	console.log(chalk.bold(`${harness.name}:`));
	if (force) {
		console.log(`  ${chalk.green(result.copied)} files updated (overwritten)`);
		console.log(`  ${chalk.gray(result.skipped)} user files preserved`);
	} else {
		// A replaced hook script is not a new file; it is listed below.
		const replaced = (result.hooks?.refreshed ?? []).filter(
			(h) => h.was !== "missing",
		).length;
		console.log(`  ${chalk.green(result.copied - replaced)} new files added`);
		console.log(`  ${chalk.gray(result.skipped)} existing files preserved`);
	}
	console.log(`  ${chalk.cyan(result.created)} new directories created`);
	printHooks(result.hooks, target, dryRun);
}

export function runUpdate(args, { showHelp }) {
	let target = process.cwd();
	let dryRun = false;
	let force = false;
	let harnessFlag = null;

	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		switch (a) {
			case "--target":
				target = resolve(args[++i] || ".");
				break;
			case "--dry-run":
				dryRun = true;
				break;
			case "--force":
				force = true;
				break;
			case "--harness":
				harnessFlag = args[++i] ?? null;
				break;
			case "--help":
			case "-h":
				showHelp();
				return;
			default:
				if (a.startsWith("--harness=")) {
					harnessFlag = a.slice("--harness=".length);
				}
		}
	}

	showBanner();

	let selected;
	if (harnessFlag) {
		try {
			selected = resolveHarnesses(harnessFlag);
		} catch (e) {
			console.error(chalk.red(e.message));
			process.exit(1);
		}
	} else {
		selected = HARNESSES.filter((h) => h.detect(target));
	}

	if (!selected.length) {
		console.error(
			chalk.red(
				"Error: No harness installation detected in this directory. Run 'badi init' first.",
			),
		);
		process.exit(1);
	}

	console.log(`${chalk.bold("Target:")} ${target}`);
	if (force) {
		console.log(
			`${chalk.bold("Mode:")} ${chalk.red("Force update")} (writes everything EXCEPT user-customizable files)`,
		);
		console.log(
			chalk.dim(
				"  Preserved: memory.md, knowledge-base.md, workspace/, plugins/",
			),
		);
		console.log(
			chalk.dim(
				"  Overwritten: settings.json, slash commands, agents, hook scripts (replaced hooks are backed up)",
			),
		);
	} else {
		console.log(
			`${chalk.bold("Mode:")} ${chalk.cyan("Safe update")} (adds new files, keeps hook scripts current, preserves other existing files)`,
		);
		console.log(
			chalk.dim(
				"  Hook scripts always match the installed badi; replaced copies go to .claude/backups/",
			),
		);
		console.log(
			chalk.dim(
				"  To also overwrite slash commands, agents and settings.json: --force",
			),
		);
	}
	console.log(
		`${chalk.bold("Harness:")} ${selected.map((h) => h.name).join(", ")}`,
	);

	let totalCopied = 0;
	let hooksChecked = false;
	let hooksFailed = false;
	for (const harness of selected) {
		const result = harness.update({
			target,
			src: TEMPLATE_DIR,
			force,
			dryRun,
		});
		// `copied` includes refreshed hook scripts, so "No new files added"
		// below is never printed after hooks were replaced.
		totalCopied += result.copied;
		if (result.hooks) hooksChecked = true;
		if (result.hooks?.error) hooksFailed = true;
		printResult(harness, result, { force, dryRun, target });
	}

	console.log("");
	if (hooksFailed) {
		// Stale hook scripts can mean a security fix that is not in effect, so
		// this must not read, or exit, as a successful update.
		console.log(
			chalk.bold.red(
				"Update incomplete: the hook scripts do not match the installed badi.",
			),
		);
		console.log(
			chalk.dim("Fix the problem reported above, then run: badi update"),
		);
		process.exit(1);
	}
	console.log(chalk.bold.green("Update complete!"));

	if (!force && totalCopied === 0) {
		console.log("");
		console.log(
			chalk.yellow(
				hooksChecked
					? "No new files added; hook scripts already match the installed badi."
					: "No new files added.",
			),
		);
		console.log(
			chalk.dim(
				"To overwrite other existing files (slash commands, agents, settings.json): badi update --force",
			),
		);
	}
}
