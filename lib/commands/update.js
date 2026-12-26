import { relative, resolve } from "node:path";
import { chalk, showBanner, TEMPLATE_DIR, VERSION } from "../cli.js";
import { SETTINGS_REL } from "../harnesses/_hook-wiring.js";
import { linkedSkillsLine } from "../harnesses/_skill-grants.js";
import {
	HARNESSES,
	reportHarnessOutcome,
	resolveHarnesses,
} from "../harnesses/index.js";
import { HOOKS_STAMP_FILE } from "../helpers.js";

const HOOK_WAS = {
	missing: "was missing",
	differs: "differed",
	link: "was a symbolic link",
};

// Hook scripts are replaced even in safe mode, so say which ones and where
// the previous copies went: a local edit must never disappear silently.
function printHooks(hooks, dryRun) {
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

// A line in the user's SKILL.md files changes, so every file is named.
function printSkillGrants(grants, dryRun) {
	if (!grants) return;
	const tools = (line) => line.slice(line.indexOf(":") + 1).trim();
	if (grants.changes.length > 0) {
		console.log(
			`  ${chalk.green(grants.changes.length)} skill files ${dryRun ? "would no longer" : "no longer"} pre-approve tools that change files, run commands or use the network:`,
		);
		for (const c of grants.changes) {
			console.log(
				`    ${chalk.yellow("!")} ${c.file}: allowed-tools: ${tools(c.from)} -> ${tools(c.to)}`,
			);
		}
		console.log(
			chalk.dim(
				"  Claude Code asks before it uses the others; a line you customised is left as it is",
			),
		);
	}
	if (grants.links.length > 0) {
		console.log(chalk.dim(`  Skills ${linkedSkillsLine(grants.links)}`));
	}
	for (const line of grants.warnings) {
		console.log(`  ${chalk.yellow("!!")} ${line}`);
	}
	if (grants.error) {
		console.log(
			`  ${chalk.red("XX")} Some skills keep their old tool grants: ${grants.error}`,
		);
	}
}

// At most this many lines about one project file, which can hold any number of
// entries.
const MAX_WARNINGS = 20;

function printWarnings(lines) {
	for (const line of lines.slice(0, MAX_WARNINGS)) {
		console.log(`  ${chalk.yellow("!!")} ${line}`);
	}
	if (lines.length > MAX_WARNINGS) {
		console.log(
			`  ${chalk.yellow("!!")} and ${lines.length - MAX_WARNINGS} more like these`,
		);
	}
}

// settings.json is the user's file: every change to it is listed. The values
// printed come from badi's own table, never from the file.
function printWiring(wiring, dryRun) {
	if (!wiring) return;
	const { changes, warnings, error } = wiring;
	if (changes.length > 0) {
		console.log(
			`  ${chalk.green(changes.length)} old values in .claude/settings.json ${dryRun ? "would be brought" : "brought"} up to date:`,
		);
		for (const c of changes) {
			const what = c.what === "matcher" ? "matcher" : `${c.hook} ${c.what}`;
			console.log(
				`    ${chalk.yellow("!")} ${c.event}: ${what}: ${c.from} -> ${c.to}`,
			);
		}
		if (wiring.sessionHooks) {
			console.log(
				`  ${chalk.yellow("!!")} Session-start hooks that never ran before will run from now on${wiring.auditWakes ? ", including the dependency audit, which contacts the package registry once a day (BADI_NO_DEP_AUDIT=1 turns it off)" : ""}`,
			);
		}
		if (wiring.scriptsUnused) {
			console.log(
				chalk.dim(
					"  The old .sh files in .claude/hooks/ are no longer used and can be deleted",
				),
			);
		}
		if (wiring.planAvailable) {
			console.log(
				chalk.dim(
					"  Available, not added: the inject-active-plan hook (UserPromptSubmit), which shows the approved plan with each prompt",
				),
			);
		}
		console.log(
			"  Start a new Claude Code session: one that is already open may keep the old hooks",
		);
	}
	printWarnings(warnings);
	if (error) console.log(`  ${chalk.red("XX")} ${error}`);
}

function printBackup(result, target, dryRun) {
	if (result.saved?.length > 0) {
		console.log(
			`  ${chalk.yellow("!")} ${dryRun ? "Would be overwritten" : "Overwritten"}, after a copy is saved: ${result.saved.join(", ")}`,
		);
	}
	if (!result.backupDir) return;
	console.log(
		`  Previous copies ${dryRun ? "would be saved" : "saved"} in: ${relative(target, result.backupDir) || result.backupDir}`,
	);
	console.log(
		chalk.dim(
			"  (kept until five newer hook backups exist; copy what you want to keep longer)",
		),
	);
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
	printSkillGrants(result.skillGrants, dryRun);
	printHooks(result.hooks, dryRun);
	printWiring(result.wiring, dryRun);
	printBackup(result, target, dryRun);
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
				"  Overwritten: settings.json, CLAUDE.md, slash commands, agents, hook scripts (copies of settings.json, CLAUDE.md and the hook scripts are saved first)",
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
				"  hook commands in settings.json that an older badi wrote are brought up to date, nothing else in it is changed;",
			),
		);
		console.log(
			chalk.dim(
				"  skills that still pre-approve the tools an older badi listed are narrowed to the current list;",
			),
		);
		console.log(
			chalk.dim(
				"  replaced copies go to .claude/backups/hooks-before-update-<date>-<time>/ (the newest five are kept)",
			),
		);
		console.log(
			chalk.dim(
				"  To also overwrite slash commands, agents, CLAUDE.md and all of settings.json: --force",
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
	const wiringFailed = new Set();
	const notRunning = [];
	let wiringChanged = false;
	let grantsFailed = false;
	const incomplete = [];
	for (const harness of selected) {
		let result;
		try {
			result = harness.update({ target, src: TEMPLATE_DIR, force, dryRun });
		} catch (e) {
			// The error itself is printed by the caller, with exit code 1.
			reportHarnessOutcome(selected, { refused: harness, incomplete });
			throw e;
		}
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
		const wiringBad = result.wiring?.error || result.wiring?.legacyLeft > 0;
		if (result.wiring?.error) wiringFailed.add(SETTINGS_REL);
		for (const rel of result.wiring?.oldFiles ?? []) wiringFailed.add(rel);
		notRunning.push(...(result.wiring?.notRunning ?? result.notRunning ?? []));
		if (result.skillGrants?.error) grantsFailed = true;
		// Narrowed skills count like replaced hooks: something was updated.
		totalCopied += result.skillGrants?.changes.length ?? 0;
		if (result.hooks?.error || wiringBad || result.skillGrants?.error) {
			incomplete.push(harness);
		}
		if (result.wiring?.changes.length > 0) wiringChanged = true;
		printResult(harness, result, { force, dryRun, target });
	}

	if (incomplete.length > 0) reportHarnessOutcome(selected, { incomplete });
	console.log("");
	if (notRunning.length > 0) {
		// Current scripts protect nothing while Claude Code does not run them.
		console.log(chalk.bold.yellow("Hooks that do not protect this project:"));
		for (const line of notRunning) console.log(`  ${line}`);
		console.log("");
	}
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
					`or install the older hook scripts of badi ${VERSION} over them: badi update --force  (also overwrites settings.json, CLAUDE.md, slash commands and agents)`,
				),
			);
		} else {
			console.log(
				chalk.dim("Fix the problem reported above, then run: badi update"),
			);
		}
		process.exit(1);
	}
	if (wiringFailed.size > 0) {
		// The current scripts are in place, but the project does not run them.
		console.log(
			chalk.bold.red(
				`Update incomplete: ${[...wiringFailed].join(" and ")}: not every hook command runs the current scripts.`,
			),
		);
		console.log(
			chalk.dim(
				"Fix the entries reported above by hand, then run: badi doctor",
			),
		);
		process.exit(1);
	}
	if (grantsFailed) {
		console.log(
			chalk.bold.red(
				"Update incomplete: some skills still pre-approve the tools an older badi listed.",
			),
		);
		console.log(
			chalk.dim("Fix the problem reported above, then run: badi update"),
		);
		process.exit(1);
	}
	console.log(chalk.bold.green("Update complete!"));

	if (!force && totalCopied === 0 && !wiringChanged) {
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
				"To overwrite other existing files (slash commands, agents, CLAUDE.md, settings.json): badi update --force",
			),
		);
	}
}
