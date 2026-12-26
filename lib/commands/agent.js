import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chalk, PKG_ROOT, showBanner } from "../cli.js";
import { plainEntry } from "../project-entry.js";
import {
	projectEntry,
	removeProjectFile,
	writeProjectFile,
} from "../project-fs.js";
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
	REPORT_UNREACHABLE,
	readReportTail,
	resolveReportPath,
	runWatcher,
	summarizeRecent,
	writeReport,
} from "../watchers/index.js";
import {
	forgetRefusal,
	lastRefusal,
	pinnedSha256,
	pinSnapshot,
	pinState,
	pinWatcher,
	readPinned,
	readWatcherFile,
	refusalAdvice,
	rememberRefusal,
	restorePin,
	unpinWatcher,
} from "../watchers/pin.js";
import {
	printable,
	printableJson,
	printableLines,
	printableMessage,
} from "../watchers/printable.js";

const TEMPLATE_DIR = join(PKG_ROOT, ".claude", "watchers");
const LOG_DIR = join(homedir(), ".config", "badi", "watcher-logs");

function watchersDir(cwd) {
	return join(cwd, ".claude", "watchers");
}

function watcherPath(cwd, name) {
	return join(watchersDir(cwd), `${name}.md`);
}

// The same file as a project path, for everything that writes or deletes it.
function watcherRel(name) {
	return `.claude/watchers/${name}.md`;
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

// The one field of a check that says what it does, by type.
const CHECK_FIELD = {
	shell: "command",
	http: "url",
	file: "path",
	log: "path",
	git: "scope",
};

// One line per check for `agent install`: what is about to be approved. The
// value comes from the watcher file, so it is shown through printable().
function describeCheck(check) {
	const field = CHECK_FIELD[check.type];
	const label = `${check.type.padEnd(6)} ${field}:`;
	if (check[field]) return `${label} ${printable(check[field])}`;
	// The git check falls back to this scope; the others fail without theirs.
	return check.type === "git"
		? `${label} "last-10-commits" (default)`
		: `${label} (not set)`;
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
	let dryRun = false;
	for (let i = 1; i < args.length; i++) {
		if (args[i] === "--template") template = args[++i];
		else if (args[i] === "--dry-run") dryRun = true;
	}
	if (!name) {
		console.error(
			chalk.red(
				"Usage: badi agent create <name> [--template <name>] [--dry-run]",
			),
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
	if (plainEntry(cwd, watcherRel(name))) {
		console.error(chalk.red(`Already exists: ${dest}`));
		process.exit(1);
	}

	let content;
	if (template) {
		if (!Object.hasOwn(TEMPLATES, template)) {
			console.error(
				chalk.red(
					`Unknown template: ${template} (available: ${Object.keys(TEMPLATES).join(", ")})`,
				),
			);
			process.exit(1);
		}
		const source = join(TEMPLATE_DIR, TEMPLATES[template]);
		if (!existsSync(source)) {
			console.error(
				chalk.red(
					`The template '${template}' is not part of this badi version (${source} is missing).`,
				),
			);
			console.error(
				chalk.dim(
					`Update badi, or create a watcher without a template: badi agent create ${name}`,
				),
			);
			process.exit(1);
		}
		content = readFileSync(source, "utf-8").replace(
			/^name: .*/m,
			`name: ${name}`,
		);
	} else {
		// minimal interactive boilerplate; a dry run asks nothing
		const desc = dryRun ? "" : await ask("Description (empty = skip): ");
		const every = (dryRun ? "" : await ask("Run interval [15m]: ")) || "15m";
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

	if (dryRun) {
		console.log(chalk.bold("DRY-RUN — nothing written to disk."));
		console.log(chalk.dim(`  Would create: ${dest}`));
		console.log(chalk.dim(`  --- content ---\n${content.trim()}`));
		return;
	}

	writeProjectFile(cwd, watcherRel(name), content, { ifExists: "refuse" });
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

// How agent list names what the schedulers answered.
function installedMarker(installed, unread) {
	const ids = installed.map((s) => s.id);
	const unknown = unread.map(([s]) => `${s.id} could not be read`).join(", ");
	if (!unread.length) {
		return ids.length
			? chalk.green(`[${ids.join(",")}]`)
			: chalk.dim("[not installed]");
	}
	return ids.length
		? `${chalk.green(`[${ids.join(",")}]`)} ${chalk.yellow(`[${unknown}]`)}`
		: chalk.yellow(`[unknown: ${unknown}]`);
}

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
	const allUnread = new Map();
	for (const f of files) {
		const fileName = basename(f, ".md");
		try {
			const w = loadWatcher(f, { root: cwd });
			const unread = [];
			const installed = findInstalled(w.name, (s, e) => unread.push([s, e]), {
				unread: allUnread,
			});
			const marker = installedMarker(installed, unread);
			const active = w.active ? "" : chalk.dim(" (inactive)");
			// An installed watcher only keeps running on schedule while the file
			// is still what was installed. The job runs `agent run <file name>`,
			// so that is the name the pin is recorded under. A pin is also a sign
			// of an installed job that could not be looked up.
			const pin =
				installed.length || unread.length ? pinState(cwd, fileName) : "valid";
			const pinNote =
				pin === "changed"
					? chalk.yellow(" (changed since install — re-run install)")
					: pin === "unpinned"
						? chalk.yellow(
								installed.length
									? " (installed without a pin — re-run install)"
									: " (no pin — if it is installed, re-run install)",
							)
						: "";
			console.log(
				`  ${w.name.padEnd(24)} ${marker} ${printable(w.every).padEnd(8)} ${w.watches.length} watch${active}${pinNote}`,
			);
		} catch (e) {
			// The file name comes from the repository as well: it is shown as it
			// is only when it is a plain watcher name, and the message can carry
			// it inside a path.
			const shown = isValidJobName(fileName) ? fileName : printable(fileName);
			const what = e?.code === "LINK" ? "refused" : "corrupt";
			console.log(
				`  ${chalk.red(shown)}  ${chalk.dim(`(${what}: ${printableMessage(e.message)})`)}`,
			);
		}
	}
	for (const [s, e] of allUnread) {
		console.error(
			chalk.yellow(
				`Cannot tell which watchers are registered with ${s.id}: ${printableMessage(e.message)}`,
			),
		);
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
 *
 * Returns false when no report could be written. Status does not depend on
 * this alert: summarizeRecent takes "not running" from the pin and shows the
 * alert found here when there is one.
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
	const { why, next } = refusalAdvice(name, pinned);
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

function printRun({ watcher, results, overall }) {
	const icon =
		overall === "ok"
			? chalk.green("OK")
			: overall === "skipped"
				? chalk.dim("--")
				: chalk.red("!!");
	console.log(`${icon}  ${watcher.name}: ${results.length} checks`);
	for (const r of results) {
		const tag = r.pass ? chalk.green("ok") : chalk.red("fail");
		// The message quotes the watcher file, the details quote command output
		// and log lines.
		console.log(`  [${tag}] ${r.check.type}: ${printableLines(r.message)}`);
		if (r.details?.length) {
			for (const d of r.details) {
				console.log(chalk.dim(`     - ${printableLines(d)}`));
			}
		}
	}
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
	} else if (!plainEntry(cwd, watcherRel(name))) {
		noWatcher(file);
	}

	let run;
	try {
		run = await runWatcher(file, { cwd, content });
	} catch (e) {
		// The checks ran and only the report failed: their result is not lost.
		if (e?.run) printRun(e.run);
		throw e;
	}
	printRun(run);
	const reportPath = resolve(cwd, run.watcher.reportTo);
	console.log(chalk.dim(`  report: ${printableMessage(reportPath)}`));
	process.exit(run.overall === "alert" ? 2 : 0);
}

// ─── install / uninstall ───

function notRegular(file, link) {
	console.error(
		chalk.red(
			`Cannot install: ${link ?? `${file} is not a regular file, or it cannot be read.`}`,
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
	if (source.status !== "ok") notRegular(file, source.link);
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

	const hasShell = w.watches.some((c) => c.type === "shell");
	if (!dryRun) {
		// What is about to be approved, in full: every check of the watcher,
		// not only its shell commands, each with the one field that says what
		// it does. A dry run approves nothing and shows the job instead.
		const header = `'${name}' will run ${w.watches.length === 1 ? "this check" : "these checks"} on schedule:`;
		console.log(hasShell ? chalk.yellow(header) : chalk.bold(header));
		for (const check of w.watches) {
			console.log(`  ${describeCheck(check)}`);
		}
		if (hasShell) {
			console.log(
				chalk.dim(
					"A shell command runs against the repository as it is at each run:\nthe pin covers the watcher file, not the scripts its commands call.",
				),
			);
		}
	}
	// shell watcher = arbitrary command in user's crontab/launchd/systemd —
	// require explicit consent (TTY: y/N prompt; scripts: --yes). Without a TTY
	// there is nobody to ask, so the absence of --yes is a refusal, not a pass.
	const needsConsent = hasShell && !dryRun && !yesFlag;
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

	// Installing again approves the file as it is now. When that is not what
	// was approved before, say so before anything is asked or recorded. The
	// comparison is with the bytes read at the top, the ones shown above.
	const approvedBefore = pinnedSha256(cwd, name);
	if (approvedBefore && approvedBefore !== source.sha256) {
		console.log(
			chalk.yellow(
				`Registering it replaces the earlier approval of '${name}': the watcher file is not the one that was installed before.`,
			),
		);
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
	console.log(
		chalk.dim(`  Will run every ${printable(w.every)} (${intervalSeconds}s)`),
	);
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
	const unread = [];
	const installed = findInstalled(name, (s, e) => unread.push([s, e]));
	// A scheduler that could not be asked may still have the job, whatever the
	// others answered.
	for (const [s, e] of unread) {
		console.error(
			chalk.red(
				`Cannot tell whether '${name}' is registered with ${s.id}: ${printableMessage(e.message)}`,
			),
		);
	}
	if (unread.length) process.exitCode = 1;
	else if (!installed.length) {
		console.log(chalk.dim(`${name}: no installed scheduler`));
	}
	for (const s of installed) {
		const r = s.uninstall({ name });
		if (r.warning) {
			console.error(
				chalk.yellow(
					`- ${s.id}: the job file was deleted, but the job could not be unloaded: ${printableMessage(r.warning)}\n  It may stay loaded until you log out. Its approval is withdrawn, so its runs are refused.`,
				),
			);
		} else if (r.existed) {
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
	if (!plainEntry(cwd, watcherRel(name))) noWatcher(file);
	const w = loadWatcher(file, { root: cwd });
	const p = resolveReportPath(cwd, w.reportTo);
	if (!existsSync(p)) {
		console.log(chalk.dim(`No report: ${printableMessage(p)}`));
		return;
	}
	const lines = readReportTail(p).split("\n");
	console.log(printableLines(lines.slice(-n).join("\n")));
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
		console.log(printableJson(summary));
		// Alerts recorded in a report are data here, not a failure; a report
		// that could not be reached is one. Not process.exit(): a pipe has to
		// get all of the output.
		if (summary.some((s) => s[REPORT_UNREACHABLE])) process.exitCode = 2;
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
		// The name of a file that is refused can be anything.
		const shown = isValidJobName(s.name) ? s.name : printable(s.name);
		console.log(`  ${shown.padEnd(24)} ${label}  (total ${s.total} reports)`);
		if (s.alerts > 0) {
			for (const e of s.alertEntries.slice(-3)) {
				console.log(chalk.dim(`    ${e.timestamp}:`));
				for (const line of e.lines) {
					console.log(chalk.dim(`      ${printableLines(line)}`));
				}
			}
		}
	}
	process.exit(summary.some((s) => s.alerts > 0) ? 2 : 0);
}

// ─── remove ───

function subRemove(args, cwd) {
	const name = args[0];
	if (!name) {
		console.error(chalk.red("Usage: badi agent remove <name>"));
		process.exit(1);
	}
	requireValidName(name);
	// Throws when .claude or .claude/watchers is a link. Asked before anything
	// is unregistered, so that a refused remove has done nothing.
	projectEntry(cwd, watcherRel(name));
	// first uninstall any scheduler
	subUninstall([name], cwd);
	const p = watcherPath(cwd, name);
	// A link at the name is itself removed, never its target.
	if (removeProjectFile(cwd, watcherRel(name))) {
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
	console.log(
		"  create <name> [--template project-health|deploy-watchdog] [--dry-run]",
	);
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
