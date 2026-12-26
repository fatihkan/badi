import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkForUpdate } from "../lib/update-check.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");

function run(args = [], env = {}) {
	return execFileSync("node", [CLI, ...args], {
		encoding: "utf-8",
		timeout: 10000,
		env: { ...process.env, ...env },
	});
}

describe("update notifier", () => {
	it("does not show a notification with BADI_NO_UPDATE_NOTIFIER=1", () => {
		const output = run(["--version"], { BADI_NO_UPDATE_NOTIFIER: "1" });
		assert.ok(!output.includes("Yeni surum mevcut"), "Bildirim gozukmemeli");
	});

	it("does not show a notification with CI=1", () => {
		const output = run(["--version"], { CI: "1" });
		assert.ok(
			!output.includes("Yeni surum mevcut"),
			"CI ortaminda bildirim gozukmemeli",
		);
	});
});

describe("update check: how often the registry is contacted", () => {
	const KEYS = ["HOME", "USERPROFILE", "CI", "BADI_NO_UPDATE_NOTIFIER"];
	const HOUR = 3600 * 1000;
	let home;
	let saved;
	let realFetch;
	let requests;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "badi-update-"));
		saved = KEYS.map((key) => [key, process.env[key]]);
		for (const key of KEYS) delete process.env[key];
		process.env.HOME = home;
		process.env.USERPROFILE = home;
		realFetch = globalThis.fetch;
		requests = 0;
	});
	afterEach(() => {
		globalThis.fetch = realFetch;
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(home, { recursive: true, force: true });
	});

	const cacheFile = () => join(home, ".config", "badi", "update-check.json");
	const cache = () => JSON.parse(readFileSync(cacheFile(), "utf-8"));
	const setCache = (value) => {
		mkdirSync(dirname(cacheFile()), { recursive: true });
		writeFileSync(cacheFile(), JSON.stringify(value));
	};
	const ago = (ms) => new Date(Date.now() - ms).toISOString();
	const answer = (fn) => {
		globalThis.fetch = async () => {
			requests++;
			return fn();
		};
	};
	const good = () => Response.json({ version: "99.0.0" });

	for (const [what, fn] of [
		["no connection", () => Promise.reject(new Error("offline"))],
		["an HTML error page", () => new Response("<html>", { status: 502 })],
		["an error with a JSON body", () => Response.json({}, { status: 404 })],
		["an answer without a version", () => Response.json({ version: 1 })],
	]) {
		it(`${what}: one request, then none for an hour`, async () => {
			answer(fn);
			for (let i = 0; i < 3; i++) assert.equal(await checkForUpdate(), null);
			assert.equal(requests, 1);
			setCache({ lastFailure: ago(HOUR + 1000) });
			await checkForUpdate();
			assert.equal(requests, 2);
		});
	}

	it("a good answer holds for a day and clears the failure", async () => {
		setCache({ lastFailure: ago(2 * HOUR) });
		answer(good);
		for (let i = 0; i < 3; i++)
			assert.equal((await checkForUpdate()).latest, "99.0.0");
		assert.equal(requests, 1);
		assert.equal(cache().lastFailure, undefined);
		setCache({ lastCheck: ago(25 * HOUR), latestVersion: "98.0.0" });
		assert.equal((await checkForUpdate()).latest, "99.0.0");
		assert.equal(requests, 2);
	});

	it("a failure keeps the version that is known", async () => {
		setCache({ lastCheck: ago(25 * HOUR), latestVersion: "98.0.0" });
		answer(() => Promise.reject(new Error("offline")));
		await checkForUpdate();
		assert.equal((await checkForUpdate()).latest, "98.0.0");
		assert.equal(requests, 1);
	});

	it("a time in the future does not stop the check", async () => {
		setCache({ lastCheck: ago(-48 * HOUR), latestVersion: "98.0.0" });
		answer(good);
		await checkForUpdate();
		assert.equal(requests, 1);
	});

	it("an opt-out makes no request and writes nothing", async () => {
		answer(good);
		process.env.BADI_NO_UPDATE_NOTIFIER = "1";
		assert.equal(await checkForUpdate(), null);
		assert.equal(requests, 0);
		assert.equal(existsSync(cacheFile()), false);
	});
});
