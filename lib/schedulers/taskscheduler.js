// Windows Task Scheduler backend.
//
// Creates a scheduled task via the `schtasks` Windows built-in CLI.
// API: the same shape as launchd/systemd (id, platform, isAvailable, install,
// uninstall, isInstalled, describe).

import { execFileSync, spawnSync } from "node:child_process";
import { isWindows } from "../platform.js";
import { runOrThrow } from "./_command.js";
import { assertInstallOptions, assertJobName } from "./validate.js";

const TASK_PREFIX = "Badi\\";

function schtasksAvailable() {
	if (!isWindows) return false;
	try {
		execFileSync("schtasks", ["/?"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

/**
 * intervalSeconds (seconds) -> schtasks /SC arguments.
 * - <60: smallest unit is 1 minute; round up to 1 minute instead of warning
 * - 60-3599: MINUTE
 * - 3600-86399: HOURLY
 * - 86400+: DAILY
 */
function intervalToSchtasksFlags(intervalSeconds) {
	const sec = Math.max(60, intervalSeconds);
	if (sec >= 86400) {
		return ["/SC", "DAILY"];
	}
	if (sec >= 3600) {
		const hours = Math.floor(sec / 3600);
		return ["/SC", "HOURLY", "/MO", String(hours)];
	}
	const minutes = Math.max(1, Math.floor(sec / 60));
	return ["/SC", "MINUTE", "/MO", String(minutes)];
}

// The task runs its command line through cmd.exe. Inside double quotes
// cmd.exe takes & | < > ^ ( ) literally, so every word is quoted, not only the
// ones with a space. Two characters cannot be carried even inside quotes: a
// double quote ends the quoting, and %NAME% is still expanded. A value with
// either is refused.
function assertCmdLiteral(value, label) {
	if (/["%]/.test(value)) {
		throw new Error(`Invalid ${label}: it cannot contain " or %`);
	}
}

function quoteWord(word) {
	// The program that receives the word reads a backslash before the closing
	// quote as escaping that quote, so backslashes at the end are doubled.
	return `"${word.replace(/\\+$/, "$&$&")}"`;
}

function quoteCommand(cmd, args) {
	return [cmd, ...args].map(quoteWord).join(" ");
}

export default {
	id: "taskscheduler",
	platform: "win32",

	isAvailable() {
		return schtasksAvailable();
	},

	install(opts, { dryRun, run = spawnSync } = {}) {
		// This registers a scheduled task. What goes into its command line is
		// checked here, not left to the caller (validate.js lists what is
		// checked; the cmd.exe rules are above).
		const { name, cmd, args, cwd, intervalSeconds } =
			assertInstallOptions(opts);
		assertCmdLiteral(cwd, "working directory");
		assertCmdLiteral(cmd, "command");
		args.forEach((arg, i) => {
			assertCmdLiteral(arg, `argument ${i + 1}`);
		});
		const taskName = `${TASK_PREFIX}${name}`;
		// set cwd with `cd /d <cwd> && <cmd> <args>`.
		const cmdLine = `cmd /c cd /d "${cwd}" && ${quoteCommand(cmd, args)}`;

		const schtasksArgs = [
			"/Create",
			"/TN",
			taskName,
			"/TR",
			cmdLine,
			"/F",
			...intervalToSchtasksFlags(intervalSeconds),
		];

		if (dryRun) {
			return { plan: taskName, content: `schtasks ${schtasksArgs.join(" ")}` };
		}

		runOrThrow(run, "schtasks", schtasksArgs);
		return { plan: taskName };
	},

	uninstall({ name }, { dryRun, run = spawnSync } = {}) {
		const taskName = `${TASK_PREFIX}${assertJobName(name)}`;
		const existed = this.isInstalled({ name });
		if (dryRun) return { plan: taskName, existed };
		if (!existed) return { plan: taskName, existed: false };
		runOrThrow(run, "schtasks", ["/Delete", "/TN", taskName, "/F"]);
		return { plan: taskName, existed: true };
	},

	isInstalled({ name }) {
		assertJobName(name);
		if (!schtasksAvailable()) return false;
		try {
			execFileSync("schtasks", ["/Query", "/TN", `${TASK_PREFIX}${name}`], {
				stdio: "ignore",
			});
			return true;
		} catch {
			return false;
		}
	},

	describe({ name }) {
		if (!this.isInstalled({ name })) return null;
		try {
			const out = execFileSync(
				"schtasks",
				["/Query", "/TN", `${TASK_PREFIX}${name}`, "/FO", "LIST", "/V"],
				{ encoding: "utf-8" },
			);
			return {
				scheduler: "taskscheduler",
				task: `${TASK_PREFIX}${name}`,
				raw: out,
			};
		} catch {
			return null;
		}
	},
};
