import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chalk, showBanner, VERSION } from "../cli.js";
import { outdatedPrompts } from "../harnesses/_outdated-prompts.js";
import { HARNESSES, resolveHarnesses } from "../harnesses/index.js";
import { auditFiles } from "../help-doctor.js";
import {
	bashAvailable,
	getSchedulerKind,
	isWindows,
	osSummary,
	utf8Hint,
} from "../platform.js";

function printReport(harness, report) {
	console.log(chalk.bold(`${harness.name}:`));
	for (const c of report.checks) {
		const icon =
			c.status === "pass"
				? chalk.green("OK")
				: c.status === "warn"
					? chalk.yellow("!!")
					: chalk.red("XX");
		console.log(`  ${icon}  ${c.label}`);
		// What exactly is wrong and how to fix it, for checks that know.
		for (const line of c.detail ?? []) {
			console.log(chalk.dim(`        ${line}`));
		}
	}
	// No finding: they may well be the user's own edits.
	const outdated = outdatedPrompts(report.outdatedPrompts);
	if (outdated) {
		console.log(
			`  ${chalk.cyan("--")}  ${outdated} in this project differ from the ones badi ${VERSION} ships; badi update keeps them, badi update --force replaces them (your edits in them included, without a copy)`,
		);
	}
	console.log("");
	console.log(
		`  ${chalk.green(`${report.pass} passed`)}  ${chalk.yellow(`${report.warn} warnings`)}  ${chalk.red(`${report.fail} failed`)}`,
	);
	console.log("");
}

function runHelpDoctor(args) {
	const target = (() => {
		const idx = args.indexOf("--target");
		return idx >= 0 ? resolve(args[idx + 1] || ".") : process.cwd();
	})();
	const jsonOutput =
		args.includes("--format") && args[args.indexOf("--format") + 1] === "json";
	const strict = args.includes("--strict");

	const commandsDir = join(target, "lib", "commands");
	const allowlistPath = join(target, ".claude", "help-doctor.allow.json");

	let files;
	try {
		// Include both top-level *.js command files AND directory-modules
		// (a dir containing index.js, e.g. mobile/, icerik/) so split commands
		// stay under help-doctor coverage.
		files = readdirSync(commandsDir, { withFileTypes: true })
			.filter((d) =>
				d.isDirectory()
					? existsSync(join(commandsDir, d.name, "index.js"))
					: d.name.endsWith(".js"),
			)
			.map((d) => join(commandsDir, d.name));
	} catch {
		console.error(chalk.red(`lib/commands/ not found: ${commandsDir}`));
		console.error(
			chalk.dim("badi doctor help only runs from the Badi repo root."),
		);
		process.exit(1);
	}

	const drift = auditFiles(files, { allowlistPath });

	if (jsonOutput) {
		console.log(
			JSON.stringify(
				{
					scanned: { files: files.length },
					drift,
					ok: drift.length === 0,
				},
				null,
				2,
			),
		);
		if (drift.length > 0 || strict) process.exit(drift.length === 0 ? 0 : 1);
		return;
	}

	showBanner();
	console.log(chalk.bold("Help-Doctor"));
	console.log(chalk.dim(`Target: ${commandsDir}`));
	console.log(chalk.dim(`Allowlist: ${allowlistPath}`));
	console.log("");

	if (drift.length === 0) {
		console.log(
			chalk.bold.green(`All ${files.length} command files drift-free.`),
		);
		return;
	}

	console.log(
		chalk.bold.red(`Drift detected (${drift.length}/${files.length}):`),
	);
	console.log("");
	for (const d of drift) {
		console.log(chalk.cyan(`  ${d.file}`));
		if (d.missingSubs.length) {
			console.log(
				chalk.yellow(`    missing subs: ${d.missingSubs.join(", ")}`),
			);
		}
		if (d.missingFlags.length) {
			console.log(
				chalk.yellow(`    missing flags: ${d.missingFlags.join(", ")}`),
			);
		}
	}
	console.log("");
	console.log(chalk.dim("Fix:"));
	console.log(chalk.dim("  1. Update the help text (showHelp or inline)"));
	console.log(
		chalk.dim(
			"  2. If a legitimate false-positive, add to .claude/help-doctor.allow.json",
		),
	);
	process.exit(1);
}

export function runDoctor(args, { showHelp }) {
	if (args[0] === "help") {
		runHelpDoctor(args.slice(1));
		return;
	}

	let target = process.cwd();
	let harnessFlag = null;

	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		switch (a) {
			case "--target":
				target = resolve(args[++i] || ".");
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
	console.log(chalk.bold("Badi Installation Verification"));
	console.log(`${chalk.bold("Target:")} ${target}`);
	console.log(`${chalk.bold("OS:")}    ${osSummary()}`);
	console.log(
		`${chalk.bold("Bash:")}  ${bashAvailable() ? chalk.green("yes") : chalk.red("no")} ${isWindows ? "(Claude Code starts the hooks through it; the hook scripts run with Node.js)" : "(not needed by the hook scripts: they run with Node.js)"}`,
	);
	console.log(`${chalk.bold("Sched:")} ${getSchedulerKind() || "none"}`);
	const hint = utf8Hint();
	if (hint) console.log(chalk.yellow(`!! ${hint}`));
	if (isWindows && !bashAvailable()) {
		console.log(
			chalk.yellow(
				"!! bash not found on Windows — hooks may not work. Install Git for Windows or WSL2.",
			),
		);
	}
	console.log("");

	let selected;
	let unclear = [];
	if (harnessFlag) {
		try {
			selected = resolveHarnesses(harnessFlag);
		} catch (e) {
			console.error(chalk.red(e.message));
			process.exit(1);
		}
	} else {
		selected = HARNESSES.filter((h) => h.detect(target));
		if (!selected.length) selected = [HARNESSES[0]]; // claude default
		unclear = HARNESSES.filter((h) => !selected.includes(h)).flatMap(
			(h) => h.unclear?.(target) ?? [],
		);
	}

	let totalPass = 0;
	let totalWarn = 0;
	let totalFail = 0;
	let newerBadi = null;
	const failed = [];

	for (const harness of selected) {
		const report = harness.doctor({ target });
		printReport(harness, report);
		totalPass += report.pass;
		totalWarn += report.warn;
		totalFail += report.fail;
		failed.push(...report.checks.filter((c) => c.status === "fail"));
		// The harnesses share .claude/hooks, so they name the same version.
		newerBadi ??= report.checks.find((c) => c.newerBadi)?.newerBadi ?? null;
	}

	console.log(chalk.bold("Total:"));
	console.log(
		`  ${chalk.green(`${totalPass} passed`)}  ${chalk.yellow(`${totalWarn} warnings`)}  ${chalk.red(`${totalFail} failed`)}`,
	);

	if (totalFail === 0 && totalWarn === 0) {
		console.log("");
		console.log(
			chalk.bold.green(
				unclear.length > 0
					? `No problems found for ${selected.map((h) => h.name).join(", ")}.`
					: "Badi installation is healthy!",
			),
		);
	} else if (totalFail === 0) {
		console.log("");
		console.log(
			chalk.bold.yellow(
				"Badi installation has minor issues. Review the details.",
			),
		);
	} else {
		console.log("");
		console.log(chalk.bold.red("Badi installation has problems."));
		console.log("");
		console.log(chalk.bold("Suggested fixes:"));
		if (newerBadi) {
			// Neither command below helps here: this badi would refuse to
			// refresh the hook scripts, or put its older ones over them.
			console.log(
				`  ${chalk.cyan("npm install -g @fatihkan/badi")}   # Upgrade badi to ${newerBadi} or later: the hook scripts in this project come from that version`,
			);
			console.log(chalk.dim("  Then run: badi doctor"));
		} else if (failed.some((c) => c.byHand)) {
			// Sending the user to an update that changes nothing would not help,
			// and badi init --force would replace the file without saving a copy.
			console.log(
				"  Edit by hand what the fix lines above name; badi update does not change it",
			);
			console.log(
				chalk.dim(
					failed.every((c) => c.byHand)
						? "  Then run: badi doctor"
						: "  Then run: badi update, for the other problems, and badi doctor",
				),
			);
		} else {
			console.log(
				`  ${chalk.cyan("badi update")}         # Adds missing files, refreshes hook scripts and old hook commands, preserves other files`,
			);
			console.log(
				`  ${chalk.cyan("badi init --force")}   # Force-reinstalls everything`,
			);
		}
	}

	if (unclear.length > 0) {
		console.log("");
		for (const line of unclear) console.log(chalk.yellow(line));
	}

	process.exit(totalFail > 0 ? 1 : 0);
}
