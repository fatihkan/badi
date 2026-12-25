import {
	existsSync,
	mkdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chalk, PKG_ROOT, showBanner } from "../cli.js";
import {
	findInstalled,
	pickScheduler,
	SCHEDULERS,
} from "../schedulers/index.js";
import { INVALID_INTERVAL, isValidJobName } from "../schedulers/validate.js";
import {
	listWatcherFiles,
	loadWatcher,
	parseEvery,
	REPORT_DIR,
	resolveReportPath,
	runWatcher,
	summarizeRecent,
	writeReport,
} from "../watchers/index.js";
import {
	forgetRefusal,
	lastRefusal,
	pinSnapshot,
	pinState,
	pinWatcher,
	readPinned,
	readWatcherFile,
	rememberRefusal,
	restorePin,
	unpinWatcher,
} from "../watchers/pin.js";

const TEMPLATE_DIR = join(PKG_ROOT, ".claude", "watchers");
const LOG_DIR = join(homedir(), ".config", "badi", "watcher-logs");

function watchersDir(cwd) {
	return join(cwd, ".claude", "watchers");
}

function watcherPath(cwd, name) {
	return join(watchersDir(cwd), `${name}.md`);
}

// A watcher name becomes a file path (the watcher file, a plist, a systemd
// unit) and those files get read, executed, unloaded or deleted. Every
// subcommand that takes a name checks it before building any path from it.
function requireValidName(name) {
	if (isValidJobName(name)) return;
	console.error(
		chalk.red(
			`Invalid watcher name: ${name} (letters, digits and hyphens only)`,
		),
	);
	process.exit(1);
}

// Text from a watcher file goes through this before it reaches the terminal.
// JSON.stringify escapes the ASCII control characters; the other characters a
// terminal acts on, or that change the order text is displayed in (DEL, the
// C1 controls, bidi and zero-width formatting), are escaped the same way.
function printable(value) {
	return JSON.stringify(String(value)).replace(
		/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
		(ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

async function ask(message) {
	if (!process.stdin.isTTY) return "";
	return new Promise((resolvePromise) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		});
		rl.question(message, (a) => {
			rl.close();
			resolvePromise(a.trim());
		});
	});
}

// ─── create ───

const TEMPLATES = {
	"project-health": "project-health.md",
	"deploy-watchdog": "deploy-watchdog.md",
};

async function subCreate(args, cwd) {
	const name = args[0];
	let template = null;
	for (let i = 1; i < args.length; i++) {
		if (args[i] === "--template") template = args[++i];
	}
	if (!name) {
		console.error(
			chalk.red("Usage: badi agent create <name> [--template <name>]"),
		);
		process.exit(1);
	}
	if (!/^[a-z0-9][a-z0-9-]{1,63}$/i.test(name)) {
		console.error(
			chalk.red(`Invalid name: ${name} (letters/digits/hyphen, 2-64)`),
		);
		process.exit(1);
	}
	const dest = watcherPath(cwd, name);
	if (existsSync(dest)) {
		console.error(chalk.red(`Already exists: ${dest}`));
		process.exit(1);
	}

	let content;
	if (template) {
		const tpl = TEMPLATES[template];
		if (!tpl) {
			console.error(
				chalk.red(
					`Unknown template: ${template} (available: ${Object.keys(TEMPLATES).join(", ")})`,
				),
			);
			process.exit(1);
		}
		content = readFileSync(join(TEMPLATE_DIR, tpl), "utf-8").replace(
			/^name: .*/m,
			`name: ${name}`,
		);
	} else {
		// minimal interactive boilerplate
		const desc = await ask("Description (empty = skip): ");
		const every = (await ask("Run interval [15m]: ")) || "15m";
		content = `---
name: ${name}
description: ${desc}
active: true
every: ${every}
watch:
  - type: shell
    command: echo "hello from ${name}"
    alert_on: exit-nonzero
report_to: .claude/workspace/watcher-reports/${name}.md
---

## Notes
${desc || `"${name}" watcher. Extend it by editing the watch types.`}
`;
	}

	mkdirSync(watchersDir(cwd), { recursive: true });
	writeFileSync(dest, content);
	console.log(chalk.green(`+ ${dest}`));
	console.log(
		chalk.dim(
			"  badi agent run " +
				name +
				"      # run manually\n  badi agent install " +
				name +
				"  # register with a scheduler",
		),
	);
}

// ─── list ───

function subList(cwd) {
	const files = listWatcherFiles(cwd);
	if (!files.length) {
		console.log(
			chalk.dim(
				"No watchers yet. Example: badi agent create project-health --template project-health",
			),
		);
		return;
	}
	console.log(chalk.bold("Watchers:"));
	for (const f of files) {
		try {
			const w = loadWatcher(f);
			const installed = findInstalled(w.name);
			const marker = installed.length
				? chalk.green(`[${installed.map((s) => s.id).join(",")}]`)
				: chalk.dim("[not installed]");
			const active = w.active ? "" : chalk.dim(" (inactive)");
			// An installed watcher only keeps running on schedule while the file
			// is still what was installed. The job runs `agent run <file name>`,
			// so that is the name the pin is recorded under.
			const pin = installed.length
				? pinState(cwd, basename(f, ".md"))
				: "valid";
			const pinNote =
				pin === "changed"
					? chalk.yellow(" (changed since install — re-run install)")
					: pin === "unpinned"
						? chalk.yellow(" (installed without a pin — re-run install)")
						: "";
			console.log(
				`  ${w.name.padEnd(24)} ${marker} ${w.every.padEnd(6)} ${w.watches.length} watch${active}${pinNote}`,
			);
		} catch (e) {
			console.log(
				`  ${chalk.red(basename(f, ".md"))}  ${chalk.dim(`(corrupt: ${e.message})`)}`,
			);
		}
	}
}

// ─── run ───

function noWatcher(file) {
	console.error(chalk.red(`No watcher: ${file}`));
	process.exit(1);
}

/**
 * Write the refusal where `badi agent status` and /start look: the report the
 * watcher file names, or the default report of that name when the file no
 * longer loads, is gone, or names a report that cannot be written.
 * summarizeRecent reads the same place in those cases.
 */
function writeRefusalAlert(cwd, name, file, message) {
	const entry = [{ check: { type: "pin" }, pass: false, message }];
	const targets = [
		{ name, description: "", reportTo: `${REPORT_DIR}/${name}.md` },
	];
	// Only a regular file is asked where its report goes: a link put in its
	// place is not followed for that.
	const source = readWatcherFile(cwd, name);
	if (source.status === "ok") {
		try {
			targets.unshift(loadWatcher(file, { content: source.content }));
		} catch {
			// it no longer loads: only the default report is left
		}
	}
	for (const target of targets) {
		try {
			writeReport(target, entry, "alert", cwd);
			return true;
		} catch {
			// try the next place
		}
	}
	return false;
}

function refuseScheduledRun(cwd, name, file, pinned) {
	let why = "it changed after it was installed";
	let next = `Review the watcher file, then run \`badi agent install ${name}\` to approve it.`;
	if (pinned.state === "unpinned") {
		why = "no installed version of it is recorded";
	} else if (pinned.missing) {
		why = "its file is gone, but it is still installed";
		next = `Restore the watcher file, or run \`badi agent uninstall ${name}\`.`;
	}
	const message = `Not run: ${why}. ${next}`;
	// The scheduler's log gets this line, and the exit code, on every run.
	console.error(chalk.red(`${name}: ${message}`));
	// The report gets one alert per refused version. A watcher that was paused
	// or edited and not installed again would otherwise add an alert at every
	// interval. Remembered only once the alert is written, so a report that
	// could not be written is tried again on the next run.
	const what = `${pinned.state}:${pinned.sha256}`;
	if (
		lastRefusal(cwd, name) !== what &&
		writeRefusalAlert(cwd, name, file, message)
	) {
		rememberRefusal(cwd, name, what);
	}
	process.exit(2);
}

async function subRun(args, cwd) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Usage: badi agent run <name>"));
		process.exit(1);
	}
	requireValidName(name);
	const file = watcherPath(cwd, name);

	// --scheduled is what the installed job passes. Nobody is watching that
	// run, and the watcher file can have changed since it was installed (a
	// pull, a merge), so it runs the content that was installed or nothing.
	// The file is read once: the text that matched the pin is the text that is
	// parsed and run below.
	let content;
	if (args.includes("--scheduled")) {
		const pinned = readPinned(cwd, name);
		if (pinned.state === "unpinned" && pinned.missing) noWatcher(file);
		if (pinned.state !== "valid") refuseScheduledRun(cwd, name, file, pinned);
		forgetRefusal(cwd, name);
		content = pinned.content;
	} else if (!existsSync(file)) {
		noWatcher(file);
	}

	const { watcher, results, overall } = await runWatcher(file, {
		cwd,
		content,
	});
	const icon =
		overall === "ok"
			? chalk.green("OK")
			: overall === "skipped"
				? chalk.dim("--")
				: chalk.red("!!");
	console.log(`${icon}  ${watcher.name}: ${results.length} checks`);
	for (const r of results) {
		const tag = r.pass ? chalk.green("ok") : chalk.red("fail");
		console.log(`  [${tag}] ${r.check.type}: ${r.message}`);
		if (r.details?.length) {
			for (const d of r.details) console.log(chalk.dim(`     - ${d}`));
		}
	}
	const reportPath = resolve(cwd, watcher.reportTo);
	console.log(chalk.dim(`  report: ${reportPath}`));
	process.exit(overall === "alert" ? 2 : 0);
}

// ─── install / uninstall ───

function notRegular(file) {
	console.error(
		chalk.red(
			`Cannot install: ${file} is not a regular file, or it cannot be read.`,
		),
	);
	process.exit(1);
}

async function subInstall(args, cwd) {
	const name = args[0];
	let preferred = null;
	let dryRun = false;
	let yesFlag = false;
	for (let i = 1; i < args.length; i++) {
		if (args[i] === "--scheduler") preferred = args[++i];
		else if (args[i] === "--dry-run") dryRun = true;
		else if (args[i] === "--yes" || args[i] === "-y") yesFlag = true;
	}
	if (!name) {
		console.error(
			chalk.red(
				"Usage: badi agent install <name> [--scheduler id] [--dry-run] [--yes]",
			),
		);
		process.exit(1);
	}
	requireValidName(name);
	const file = watcherPath(cwd, name);
	// Read once. What is parsed, shown and confirmed below is what gets pinned,
	// whatever happens to the file while the prompt is open.
	const source = readWatcherFile(cwd, name);
	if (source.status === "missing") noWatcher(file);
	if (source.status !== "ok") notRegular(file);
	const w = loadWatcher(file, { content: source.content });
	// The job is registered as `agent run <name>`, which loads <name>.md. If
	// the file declared another name, the job would run a different watcher
	// file than the one being reviewed and confirmed here.
	if (w.name !== name) {
		console.error(
			chalk.red(
				`The watcher file declares name '${w.name}' but is stored as '${name}.md'. Make them match before installing.`,
			),
		);
		process.exit(1);
	}
	const intervalSeconds = parseEvery(w.every) || 900;

	// shell watcher = arbitrary command in user's crontab/launchd/systemd —
	// require explicit consent (TTY: y/N prompt; scripts: --yes). Without a TTY
	// there is nobody to ask, so the absence of --yes is a refusal, not a pass.
	const shellCommands = w.watches
		.filter((c) => c.type === "shell")
		.map((c) => c.command ?? "");
	if (shellCommands.length && !dryRun) {
		// What is being agreed to, in full. The command text comes from the
		// repository, so it is shown escaped.
		console.log(
			chalk.yellow(
				`'${name}' will run ${shellCommands.length === 1 ? "this shell command" : "these shell commands"} on schedule:`,
			),
		);
		for (const command of shellCommands) {
			console.log(`  ${printable(command)}`);
		}
		console.log(
			chalk.dim(
				"A shell command runs against the repository as it is at each run:\nthe pin covers the watcher file, not the scripts its commands call.",
			),
		);
	}
	const needsConsent = shellCommands.length > 0 && !dryRun && !yesFlag;
	if (needsConsent && !process.stdin.isTTY) {
		console.error(
			chalk.red(
				`'${name}' runs a shell command. Re-run with --yes to register it from a non-interactive session.`,
			),
		);
		process.exit(1);
	}

	const scheduler = pickScheduler(preferred);
	const job = {
		name: w.name,
		cmd: process.execPath, // node binary
		args: [
			resolve(PKG_ROOT, "bin", "badi.js"),
			"agent",
			"run",
			w.name,
			"--scheduled",
		],
		cwd,
		intervalSeconds,
		logDir: LOG_DIR,
	};
	// Ask the adapter first, without writing anything. Whatever it rejects (an
	// interval no scheduler takes, a directory it cannot write down) has to
	// fail here, before a pin is recorded: a failed install must not leave the
	// new content approved for a job that an earlier install registered.
	let preview;
	try {
		preview = scheduler.install(job, { dryRun: true });
	} catch (e) {
		const reason =
			e?.code === INVALID_INTERVAL
				? `its \`every\` field (${printable(w.every)}) is not an interval a scheduler takes. Use one between 1 minute and 31 days.`
				: e.message;
		console.error(chalk.red(`Cannot install '${name}': ${reason}`));
		process.exit(1);
	}

	if (dryRun) {
		console.log(chalk.bold("DRY-RUN — nothing written to disk."));
		console.log(chalk.dim(`  Scheduler: ${scheduler.id}`));
		console.log(chalk.dim(`  Plan: ${JSON.stringify(preview.plan)}`));
		const c = preview.content;
		if (typeof c === "string") {
			console.log(chalk.dim(`  --- content ---\n${c.trim()}`));
		} else if (c && typeof c === "object") {
			for (const k of Object.keys(c)) {
				console.log(chalk.dim(`  --- ${k} ---\n${String(c[k]).trim()}`));
			}
		}
		return;
	}

	if (needsConsent) {
		const answer = await ask(
			chalk.yellow("Register it with the scheduler? [y/N]: "),
		);
		if (!/^y(es)?$/i.test(answer)) {
			console.log(chalk.dim("Cancelled."));
			return;
		}
	}

	// Pin, then register: a registered job never exists without the pin its
	// runs are checked against. The pin is of the bytes read at the top, the
	// ones that were parsed and shown. If registering fails, the earlier pin
	// (or none) is put back, so the outcome matches the error the user sees.
	const previousPin = pinSnapshot(cwd, name);
	if (!pinWatcher(cwd, name, source)) notRegular(file);
	try {
		scheduler.install(job);
	} catch (e) {
		try {
			restorePin(cwd, name, previousPin);
		} catch {
			// the registration error is the one to report
		}
		throw e;
	}
	console.log(chalk.green(`+ Registered with ${scheduler.id}`));
	console.log(chalk.dim(`  Will run every ${w.every} (${intervalSeconds}s)`));
}

function subUninstall(args, cwd) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Usage: badi agent uninstall <name>"));
		process.exit(1);
	}
	requireValidName(name);
	// Whatever is or is not registered, this content is no longer approved.
	unpinWatcher(cwd, name);
	const installed = findInstalled(name);
	if (!installed.length) {
		console.log(chalk.dim(`${name}: no installed scheduler`));
		return;
	}
	for (const s of installed) {
		const r = s.uninstall({ name });
		if (r.existed) {
			console.log(chalk.green(`- ${s.id}: cleaned up`));
		}
	}
}

// ─── tail ───

function subTail(args, cwd) {
	const name = args[0];
	let n = 20;
	for (let i = 1; i < args.length; i++) {
		if (args[i] === "-n") n = Number.parseInt(args[++i], 10) || 20;
	}
	if (!name) {
		console.error(chalk.red("Usage: badi agent tail <name> [-n N]"));
		process.exit(1);
	}
	requireValidName(name);
	const file = watcherPath(cwd, name);
	if (!existsSync(file)) {
		console.error(chalk.red(`No watcher: ${file}`));
		process.exit(1);
	}
	const w = loadWatcher(file);
	const p = resolveReportPath(cwd, w.reportTo);
	if (!existsSync(p)) {
		console.log(chalk.dim(`No report: ${p}`));
		return;
	}
	const lines = readFileSync(p, "utf-8").split("\n");
	const tail = lines.slice(-n).join("\n");
	console.log(tail);
}

// ─── status ───

function subStatus(args, cwd) {
	let sinceMs = 24 * 3600 * 1000;
	let format = "text";
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--since") {
			const raw = args[++i] || "24h";
			const m = raw.match(/^(\d+)(h|m|d)$/);
			if (m) {
				const n = Number.parseInt(m[1], 10);
				sinceMs =
					m[2] === "d"
						? n * 86400_000
						: m[2] === "h"
							? n * 3_600_000
							: n * 60_000;
			}
		} else if (args[i] === "--format") {
			format = args[++i];
		}
	}
	const summary = summarizeRecent(cwd, sinceMs);
	if (format === "json") {
		console.log(JSON.stringify(summary, null, 2));
		return;
	}
	if (!summary.length) {
		console.log(chalk.dim("No registered watcher."));
		return;
	}
	console.log(chalk.bold(`In the last ${Math.round(sinceMs / 3_600_000)}h:`));
	for (const s of summary) {
		const label =
			s.alerts > 0 ? chalk.red(`!! ${s.alerts} alerts`) : chalk.green("OK");
		console.log(`  ${s.name.padEnd(24)} ${label}  (total ${s.total} reports)`);
		if (s.alerts > 0) {
			for (const e of s.alertEntries.slice(-3)) {
				console.log(chalk.dim(`    ${e.timestamp}:`));
				for (const line of e.lines) {
					console.log(chalk.dim(`      ${line}`));
				}
			}
		}
	}
	const anyAlert = summary.some((s) => s.alerts > 0);
	process.exit(anyAlert ? 2 : 0);
}

// ─── remove ───

function subRemove(args, cwd) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Usage: badi agent remove <name>"));
		process.exit(1);
	}
	requireValidName(name);
	// first uninstall any scheduler
	subUninstall([name], cwd);
	const p = watcherPath(cwd, name);
	if (existsSync(p)) {
		unlinkSync(p);
		console.log(chalk.green(`- ${p} deleted`));
	} else {
		console.log(chalk.dim(`${p} already gone`));
	}
}

// ─── help ───

function showAgentHelp() {
	console.log(chalk.bold("badi agent — background watcher management"));
	console.log("");
	console.log("Commands:");
	console.log("  create <name> [--template project-health|deploy-watchdog]");
	console.log("  list");
	console.log("  run <name>                       # run manually (test)");
	console.log(
		"  run <name> --scheduled           # what the installed job runs: only the pinned file",
	);
	console.log("  install <name> [--scheduler id] [--dry-run] [--yes]");
	console.log("  uninstall <name>");
	console.log("  tail <name> [-n N]");
	console.log("  status [--since 24h|7d] [--format text|json]");
	console.log(
		"  remove <name>                    # delete watcher.md + scheduler",
	);
	console.log("");
	console.log(
		chalk.dim(
			"install pins the watcher file as it is. If the file changes later, the\nscheduled runs stop until you run install again. The pin covers the watcher\nfile, not the scripts its commands call: a shell check runs against the\nrepository as it is at each run.\n\nA relative `path` in a file or log check must stay inside the project. Use an\nabsolute path to watch a file elsewhere.",
		),
	);
	console.log("");
	console.log("Supported schedulers:");
	for (const s of SCHEDULERS) {
		const avail = s.isAvailable()
			? chalk.green("[available]")
			: chalk.dim("[unavailable]");
		console.log(`  ${s.id.padEnd(10)} ${s.platform.padEnd(7)} ${avail}`);
	}
}

// ─── dispatch ───

export async function runAgent(args) {
	const cwd = process.cwd();
	const sub = args[0];
	const rest = args.slice(1);
	if (!sub || sub === "--help" || sub === "-h") {
		showBanner();
		showAgentHelp();
		return;
	}
	switch (sub) {
		case "create":
			return subCreate(rest, cwd);
		case "list":
			return subList(cwd);
		case "run":
			return subRun(rest, cwd);
		case "install":
			return subInstall(rest, cwd);
		case "uninstall":
			return subUninstall(rest, cwd);
		case "tail":
			return subTail(rest, cwd);
		case "status":
			return subStatus(rest, cwd);
		case "remove":
			return subRemove(rest, cwd);
		default:
			console.error(chalk.red(`Unknown subcommand: ${sub}`));
			process.exit(1);
	}
}
