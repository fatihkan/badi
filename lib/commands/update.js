import { relative, resolve } from "node:path";
import { chalk, showBanner, TEMPLATE_DIR, VERSION } from "../cli.js";
import { HARNESSES, resolveHarnesses } from "../harnesses/index.js";
import { HOOKS_STAMP_FILE } from "../helpers.js";

const HOOK_WAS = {
	missing: "was missing",
	differs: "differed",
	link: "was a symbolic link",
};

// Hook scripts are replaced even in safe mode, so say which ones and where
// the previous copies went: a local edit must never disappear silently.
function printHooks(hooks, target, dryRun) {
	if (!hooks) return;
	// A move that failed stops the refresh: what was replaced by then is
	// listed, but not as a set that matches the installed badi.
	const partly = !dryRun && Boolean(hooks.error) && hooks.refreshed.length > 0;
	if (hooks.refreshed.length > 0) {
		const what = dryRun
			? "would be refreshed to match the installed badi"
			: partly
				? "replaced before the refresh stopped"
				: "refreshed to match the installed badi";
		console.log(
			`  ${chalk.green(hooks.refreshed.length)} hook scripts ${what}:`,
		);
		for (const h of hooks.refreshed) {
			console.log(
				`    ${chalk.yellow("!")} .claude/${h.file} (${HOOK_WAS[h.was] ?? h.was})`,
			);
		}
	}
	if (hooks.backupDir) {
		console.log(
			`  Previous copies ${dryRun ? "would be saved" : "saved"} in: ${relative(target, hooks.backupDir) || hooks.backupDir}`,
		);
		console.log(
			chalk.dim(
				"  (kept until five newer hook backups exist; copy what you want to keep longer)",
			),
		);
	}
	// A removed backup must not disappear silently either.
	if (hooks.prunedBackups?.length > 0) {
		console.log(
			chalk.dim(
				`  Older hook backups removed from .claude/backups/: ${hooks.prunedBackups.join(", ")}`,
			),
		);
	}
	for (const note of hooks.notes) {
		console.log(`  ${chalk.yellow("!!")} ${note}`);
	}
	if (hooks.stamped) {
		console.log(
			chalk.dim(
				`  Recorded in .claude/hooks/${HOOKS_STAMP_FILE}: these hook scripts are the set of badi ${VERSION}`,
			),
		);
	}
	if (hooks.error) {
		const outcome = dryRun
			? "cannot be refreshed"
			: partly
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
		console.log(
			chalk.dim(
				"  Hook scripts written by a newer badi are replaced by this badi's older set as well",
			),
		);
	} else {
		console.log(
			`${chalk.bold("Mode:")} ${chalk.cyan("Safe update")} (adds new files, keeps hook scripts current, preserves other existing files)`,
		);
		console.log(
			chalk.dim(
				"  Hook scripts always match the installed badi, unless a newer badi wrote them;",
			),
		);
		console.log(
			chalk.dim(
				"  replaced copies go to .claude/backups/hooks-before-update-<date>-<time>/ (the newest five are kept)",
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
	let hooksFromNewer = null;
	let hooksOtherFailure = false;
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
		if (result.hooks?.error) {
			hooksFailed = true;
			// With --force a newer stamp is no reason to stop, so an error
			// beside one is some other failure.
			if (result.hooks.newerStamp && !force) {
				hooksFromNewer = result.hooks.newerStamp;
			} else {
				hooksOtherFailure = true;
			}
		}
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
		if (hooksFromNewer && !hooksOtherFailure) {
			// Running the same update again cannot help: this badi is the
			// older side.
			console.log(
				chalk.dim(
					`They come from badi ${hooksFromNewer} and were left as they are. Upgrade badi to ${hooksFromNewer} or later (npm install -g @fatihkan/badi),`,
				),
			);
			console.log(
				chalk.dim(
					`or install the older hook scripts of badi ${VERSION} over them: badi update --force  (also overwrites settings.json, slash commands and agents)`,
				),
			);
		} else {
			console.log(
				chalk.dim("Fix the problem reported above, then run: badi update"),
			);
		}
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
