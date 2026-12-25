import cron from "./cron.js";
import launchd from "./launchd.js";
import systemd from "./systemd.js";
import taskscheduler from "./taskscheduler.js";
import { assertJobName } from "./validate.js";

/**
 * Scheduler registry. Each adapter exports:
 *   id, platform, isAvailable(),
 *   install(opts, {dryRun}), uninstall(opts, {dryRun}),
 *   isInstalled(opts), describe(opts)
 *
 * install() opts shape:
 *   { name, cmd, args, cwd, intervalSeconds, logDir }
 * logDir is optional. Without it the cron job discards its output: no adapter
 * falls back to a directory other users can write to, such as /tmp.
 */
export const SCHEDULERS = [launchd, systemd, taskscheduler, cron];

/**
 * Pick the best available scheduler for the current platform.
 * Order: platform-specific native first, cron as universal fallback.
 */
export function pickScheduler(preferred = null) {
	if (preferred) {
		const s = SCHEDULERS.find((x) => x.id === preferred);
		if (!s) throw new Error(`Unknown scheduler: ${preferred}`);
		if (!s.isAvailable())
			throw new Error(`${preferred} is not available on this system`);
		return s;
	}
	for (const s of SCHEDULERS) {
		if (s.isAvailable()) return s;
	}
	throw new Error(
		"No scheduler available (no launchd/systemd/taskscheduler/cron)",
	);
}

export function findInstalled(name) {
	// Fail loudly here: the per-adapter try/catch below would turn an invalid
	// name into "not installed".
	assertJobName(name);
	const hits = [];
	for (const s of SCHEDULERS) {
		if (!s.isAvailable()) continue;
		try {
			if (s.isInstalled({ name })) hits.push(s);
		} catch {}
	}
	return hits;
}

export { cron, launchd, systemd, taskscheduler };
