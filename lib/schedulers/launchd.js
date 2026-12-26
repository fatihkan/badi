import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runOrThrow, runTool, snapshotFiles } from "./_command.js";
import { assertInstallOptions, assertJobName } from "./validate.js";

const LABEL_PREFIX = "com.badi.watcher.";
// launchd removes a job in the background, and refuses to load its successor
// until it is done.
const RELOAD_ATTEMPTS = 10;
const RELOAD_WAIT_MS = 200;

function sleepSync(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function bootstrap(run, sleep, uid, plist, attempts) {
	for (let left = attempts - 1; ; left--) {
		try {
			runOrThrow(run, "launchctl", ["bootstrap", `gui/${uid}`, plist]);
			return;
		} catch (e) {
			if (left <= 0) throw e;
			sleep(RELOAD_WAIT_MS);
		}
	}
}

const NOT_LOADED = /No such process|Could not find (?:specified )?service/i;

/**
 * Unload the job. Returns what launchctl said when that failed and the job can
 * still be loaded, else null: a job that is not loaded is nothing to unload.
 */
function unload(run, name, plist) {
	const uid = process.getuid?.();
	if (uid === undefined) {
		const failure = runTool(run, "launchctl", ["unload", plist]);
		return failure && !NOT_LOADED.test(failure.output) ? failure.message : null;
	}
	const failure = runTool(run, "launchctl", ["bootout", `gui/${uid}`, plist]);
	if (!failure || NOT_LOADED.test(failure.output)) return null;
	// Some macOS versions answer "5: Input/output error" for a job that is not
	// loaded. Whether it is loaded is a question of its own.
	const target = `gui/${uid}/${LABEL_PREFIX}${name}`;
	const asked = runTool(run, "launchctl", ["print", target]);
	return asked && NOT_LOADED.test(asked.output) ? null : failure.message;
}

function plistPath(name) {
	return join(
		homedir(),
		"Library",
		"LaunchAgents",
		`${LABEL_PREFIX}${name}.plist`,
	);
}

function xmlEscape(s) {
	return String(s)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function buildPlist({
	label,
	cmd,
	args,
	cwd,
	intervalSeconds,
	logOut,
	logErr,
}) {
	const argXml = [cmd, ...args]
		.map((a) => `    <string>${xmlEscape(a)}</string>`)
		.join("\n");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>
  <key>StartInterval</key>
  <integer>${intervalSeconds}</integer>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(cwd)}</string>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logOut)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logErr)}</string>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
`;
}

export default {
	id: "launchd",
	platform: "darwin",

	isAvailable() {
		return process.platform === "darwin";
	},

	install(opts, { dryRun, run = spawnSync, sleep = sleepSync } = {}) {
		// This writes a LaunchAgent: a job that keeps running unattended. What
		// goes into it is checked here, not left to the caller (validate.js lists
		// what is checked).
		const { name, cmd, args, cwd, intervalSeconds } =
			assertInstallOptions(opts);
		const logDir =
			opts.logDir || join(homedir(), ".config", "badi", "watcher-logs");
		const label = `${LABEL_PREFIX}${name}`;
		const plist = plistPath(name);
		const logOut = join(logDir, `${name}.out.log`);
		const logErr = join(logDir, `${name}.err.log`);
		if (!dryRun && !existsSync(logDir)) mkdirSync(logDir, { recursive: true });
		const content = buildPlist({
			label,
			cmd,
			args,
			cwd,
			intervalSeconds,
			logOut,
			logErr,
		});
		if (dryRun) return { plan: plist, content };
		mkdirSync(join(plist, ".."), { recursive: true });
		const restore = snapshotFiles([plist]);
		writeFileSync(plist, content);
		// launchctl bootout/bootstrap for gui/<uid> would be proper; load is
		// deprecated but still works on user domain. Fallback for wider macOS compat.
		const uid = process.getuid?.();
		let unloaded = false;
		try {
			if (uid !== undefined) {
				// Fails when no such job is loaded, which is the usual case.
				const old = run("launchctl", ["bootout", `gui/${uid}`, plist], {
					stdio: "ignore",
				});
				unloaded = old.status === 0;
				const attempts = unloaded ? RELOAD_ATTEMPTS : 1;
				bootstrap(run, sleep, uid, plist, attempts);
			} else {
				const old = run("launchctl", ["unload", plist], { stdio: "ignore" });
				unloaded = old.status === 0;
				runOrThrow(run, "launchctl", ["load", "-w", plist]);
			}
		} catch (e) {
			restore();
			if (!unloaded || !existsSync(plist)) throw e;
			throw new Error(
				`${e.message}\nThe earlier job of '${name}' was unloaded and does not run now. Its job file is back in place, and launchd reads it at the next login. To register it again now, run: badi agent install ${name}`,
				{ cause: e },
			);
		}
		return { plan: plist };
	},

	// `warning` in the result: the job file is gone, the job may still be loaded.
	uninstall({ name }, { dryRun, run = spawnSync } = {}) {
		// The name becomes a file path that is unloaded and deleted.
		const plist = plistPath(assertJobName(name));
		if (dryRun) return { plan: plist, existed: existsSync(plist) };
		if (!existsSync(plist)) return { plan: plist, existed: false };
		const warning = unload(run, name, plist);
		unlinkSync(plist);
		return { plan: plist, existed: true, warning };
	},

	isInstalled({ name }) {
		return existsSync(plistPath(assertJobName(name)));
	},

	describe({ name }) {
		const p = plistPath(assertJobName(name));
		if (!existsSync(p)) return null;
		const raw = readFileSync(p, "utf-8");
		const interval = raw.match(/<key>StartInterval<\/key>\s*<integer>(\d+)/);
		return {
			scheduler: "launchd",
			plist: p,
			intervalSeconds: interval ? Number.parseInt(interval[1], 10) : null,
		};
	},
};
