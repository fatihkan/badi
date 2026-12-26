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

const SERVICE_PREFIX = "badi-watcher-";

function unitDir() {
	return join(homedir(), ".config", "systemd", "user");
}
function servicePath(name) {
	return join(unitDir(), `${SERVICE_PREFIX}${name}.service`);
}
function timerPath(name) {
	return join(unitDir(), `${SERVICE_PREFIX}${name}.timer`);
}

function intervalToOnUnitActive(intervalSeconds) {
	if (intervalSeconds >= 86400) {
		const days = Math.round(intervalSeconds / 86400);
		return `${days}d`;
	}
	if (intervalSeconds >= 3600) {
		const h = Math.round(intervalSeconds / 3600);
		return `${h}h`;
	}
	const m = Math.max(1, Math.round(intervalSeconds / 60));
	return `${m}min`;
}

// systemd expands "%x" specifiers everywhere in a unit and "$VAR" inside
// ExecStart, and splits ExecStart on whitespace. A path or argument is data,
// so both are doubled and anything with whitespace, quotes or a backslash is
// quoted (a bare backslash at the end of the line would continue it). A word
// that is exactly ";" is quoted too: bare, it separates two commands.
//
// Not handled here: systemd reads a leading "-", "@", "+", "!" or ":" on the
// command word as its own prefix. A caller that does not pass an absolute
// path as the command has to rule those out itself.
function unitValue(value) {
	return value.replace(/%/g, "%%");
}

function execWord(word) {
	const escaped = unitValue(word).replace(/\$/g, "$$$$");
	if (word !== ";" && !/[\s"'\\]/.test(word)) return escaped;
	return `"${escaped.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function buildService({ cmd, args, cwd, description }) {
	const execStart = [cmd, ...args].map(execWord).join(" ");
	return `[Unit]
Description=${description}

[Service]
Type=oneshot
WorkingDirectory=${unitValue(cwd)}
ExecStart=${execStart}
`;
}

function buildTimer({ description, intervalSeconds }) {
	const every = intervalToOnUnitActive(intervalSeconds);
	return `[Unit]
Description=Timer for ${description}

[Timer]
OnBootSec=2min
OnUnitActiveSec=${every}
Persistent=true

[Install]
WantedBy=timers.target
`;
}

// What systemctl says about a unit it does not know. Not "No such file or
// directory": that is also how it reports that it cannot reach the user bus.
const NOT_LOADED =
	/\bunit (?:file )?\S+ (?:is )?(?:not loaded|does not exist|could not be found)/i;

function systemctlAvailable() {
	const r = spawnSync("systemctl", ["--user", "--version"], {
		stdio: "ignore",
	});
	return r.status === 0;
}

export default {
	id: "systemd",
	platform: "linux",

	isAvailable() {
		return process.platform === "linux" && systemctlAvailable();
	},

	install(opts, { dryRun, run = spawnSync } = {}) {
		// This writes and enables a systemd user unit. What goes into it is
		// checked here, not left to the caller (validate.js lists what is checked).
		const { name, cmd, args, cwd, intervalSeconds } =
			assertInstallOptions(opts);
		const svc = servicePath(name);
		const tmr = timerPath(name);
		const description = `Badi watcher: ${name}`;
		const serviceContent = buildService({ cmd, args, cwd, description });
		const timerContent = buildTimer({ description, intervalSeconds });

		if (dryRun) {
			return {
				plan: { service: svc, timer: tmr },
				content: { service: serviceContent, timer: timerContent },
			};
		}
		if (!existsSync(unitDir())) mkdirSync(unitDir(), { recursive: true });
		const timer = `${SERVICE_PREFIX}${name}.timer`;
		const restore = snapshotFiles([svc, tmr]);
		const hadTimer = existsSync(tmr);
		writeFileSync(svc, serviceContent);
		writeFileSync(tmr, timerContent);
		try {
			runOrThrow(run, "systemctl", ["--user", "daemon-reload"]);
			runOrThrow(run, "systemctl", ["--user", "enable", "--now", timer]);
		} catch (e) {
			// Enabling can succeed where starting fails; undo it for a new timer.
			if (!hadTimer)
				run("systemctl", ["--user", "disable", timer], { stdio: "ignore" });
			restore();
			run("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
			throw e;
		}
		return { plan: { service: svc, timer: tmr } };
	},

	// `warning` in the result: the unit files are gone, the timer may still run.
	uninstall({ name }, { dryRun, run = spawnSync } = {}) {
		// The name becomes unit file paths that are disabled and deleted.
		assertJobName(name);
		const svc = servicePath(name);
		const tmr = timerPath(name);
		const existed = existsSync(svc) || existsSync(tmr);
		if (dryRun) return { plan: { service: svc, timer: tmr }, existed };
		if (!existed) return { plan: { service: svc, timer: tmr }, existed: false };
		const failure = runTool(run, "systemctl", [
			"--user",
			"disable",
			"--now",
			`${SERVICE_PREFIX}${name}.timer`,
		]);
		const warning =
			failure && !NOT_LOADED.test(failure.output) ? failure.message : null;
		for (const p of [svc, tmr]) if (existsSync(p)) unlinkSync(p);
		run("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
		return { plan: { service: svc, timer: tmr }, existed: true, warning };
	},

	isInstalled({ name }) {
		return existsSync(timerPath(assertJobName(name)));
	},

	describe({ name }) {
		const tmr = timerPath(assertJobName(name));
		if (!existsSync(tmr)) return null;
		const raw = readFileSync(tmr, "utf-8");
		const m = raw.match(/OnUnitActiveSec=(\S+)/);
		return {
			scheduler: "systemd",
			service: servicePath(name),
			timer: tmr,
			every: m ? m[1] : null,
		};
	},
};
