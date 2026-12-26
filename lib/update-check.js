import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chalk, VERSION } from "./cli.js";
import { semverGt } from "./helpers.js";

// semverGt now lives in lib/helpers.js (single semver source); re-exported so
// existing importers of this module keep working.
export { semverGt };

const CHECK_INTERVAL_MS = 24 * 3600 * 1000;
// After a check that failed. Without it an unreachable registry would be
// contacted again by every single command.
const RETRY_INTERVAL_MS = 3600 * 1000;

/** True when `stamp` is less than `ms` ago. A time in the future is not. */
function isWithin(stamp, ms) {
	const age = Date.now() - new Date(stamp ?? Number.NaN).getTime();
	return age >= 0 && age < ms;
}

function readCache(file) {
	try {
		return JSON.parse(readFileSync(file, "utf-8")) ?? {};
	} catch {
		return {}; // absent or unreadable
	}
}

function writeCache(dir, file, cache) {
	try {
		mkdirSync(dir, { recursive: true });
		writeFileSync(file, JSON.stringify(cache));
	} catch {
		// Cache write error
	}
}

async function fetchLatest() {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 3000);
	try {
		const res = await fetch(
			"https://registry.npmjs.org/@fatihkan/badi/latest",
			{ signal: controller.signal },
		);
		if (!res.ok) return null;
		const { version } = await res.json();
		return typeof version === "string" &&
			/^\d+\.\d+\.\d+[\w.+-]*$/.test(version)
			? version
			: null;
	} catch {
		return null;
	} finally {
		clearTimeout(timeout);
	}
}

export async function checkForUpdate() {
	if (process.env.BADI_NO_UPDATE_NOTIFIER === "1" || process.env.CI)
		return null;

	const configDir = join(homedir(), ".config", "badi");
	const cacheFile = join(configDir, "update-check.json");
	const cache = readCache(cacheFile);
	const known = (latest) => (latest ? { current: VERSION, latest } : null);

	if (
		isWithin(cache.lastCheck, CHECK_INTERVAL_MS) ||
		isWithin(cache.lastFailure, RETRY_INTERVAL_MS)
	) {
		return known(cache.latestVersion);
	}

	const latest = await fetchLatest();
	const now = new Date().toISOString();
	writeCache(
		configDir,
		cacheFile,
		latest
			? { lastCheck: now, latestVersion: latest }
			: { ...cache, lastFailure: now },
	);
	return known(latest);
}

export function showUpdateBanner(info) {
	if (!info || !semverGt(info.latest, info.current)) return;
	console.log("");
	console.log(
		chalk.yellow("┌─────────────────────────────────────────────────┐"),
	);
	console.log(
		chalk.yellow(
			`│  New version available: ${chalk.bold(info.current)} → ${chalk.bold.green(info.latest)}${" ".repeat(Math.max(0, 21 - info.current.length - info.latest.length))}│`,
		),
	);
	console.log(
		chalk.yellow(
			`│  Update: ${chalk.cyan("npm install -g @fatihkan/badi")}          │`,
		),
	);
	console.log(
		chalk.yellow("└─────────────────────────────────────────────────┘"),
	);
}
