// Watcher files and their reports are repository content: what they hold must
// not stall the reader, reach inherited object properties, crash the parser
// or drive the terminal.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
	loadWatcher,
	MAX_REPORT_BYTES,
	readRecentEntries,
	readReportTail,
	runWatcher,
} from "../lib/watchers/index.js";
import { WatcherError } from "../lib/watchers/parse.js";
import { printableJson, printableLines } from "../lib/watchers/printable.js";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const DAY = 24 * 3600 * 1000;
const TMP = mkdtempSync(join(tmpdir(), "badi-watcher-untrusted-"));
const previousState = process.env.BADI_STATE_HOME;
before(() => {
	process.env.BADI_STATE_HOME = join(TMP, "state");
});
after(() => {
	if (previousState === undefined) delete process.env.BADI_STATE_HOME;
	else process.env.BADI_STATE_HOME = previousState;
	rmSync(TMP, { recursive: true, force: true });
});

let project;
let reports;
let count = 0;
beforeEach(() => {
	project = join(TMP, `project-${++count}`);
	reports = join(project, ".claude", "workspace", "watcher-reports");
	mkdirSync(reports, { recursive: true });
	mkdirSync(join(project, ".claude", "watchers"));
});

function watcher(name, watch, extra = "") {
	const file = join(project, ".claude", "watchers", `${name}.md`);
	writeFileSync(
		file,
		`---\nname: ${name}\nevery: 15m\n${extra}watch:\n${watch}\n---\n`,
	);
	return file;
}

function heading(overall = "ALERT", ageMs = 0) {
	const d = new Date(Date.now() - ageMs);
	const pad = (n) => String(n).padStart(2, "0");
	return `## ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} — ${overall}`;
}

function badi(...args) {
	const home = join(TMP, "home");
	const r = spawnSync(process.execPath, [CLI, "agent", ...args], {
		cwd: project,
		encoding: "utf-8",
		timeout: 30000,
		env: {
			...process.env,
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			BADI_STATE_HOME: join(TMP, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
		},
	});
	return { status: r.status, out: r.stdout + r.stderr };
}

describe("reading a report", () => {
	it("a long run of newlines takes no noticeable time", () => {
		const file = join(reports, "r.md");
		writeFileSync(
			file,
			`${heading()}\n- [FAIL] a\n${"\n".repeat(500_000)}x\n${heading("OK")}\n- b\n`,
		);
		const start = performance.now();
		const entries = readRecentEntries(file, DAY);
		assert.ok(performance.now() - start < 2000);
		assert.equal(entries.length, 2);
		assert.equal(entries[0].lines[0], "- [FAIL] a");
		assert.deepEqual(entries[1].lines, ["- b"]);
	});

	it("only the end of a huge report is read, in whole lines", () => {
		const file = join(reports, "r.md");
		const tail = `${heading()}\n- [FAIL] new\n`;
		// The cut falls inside the filler, right before a "## " that is not at
		// the start of a line.
		const fake = `${heading()}\n`;
		const filler = "y".repeat(MAX_REPORT_BYTES);
		writeFileSync(file, `${heading()}\n- old\n${filler}\n${tail}`);
		assert.ok(readReportTail(file).length <= MAX_REPORT_BYTES);
		const entries = readRecentEntries(file, DAY);
		assert.deepEqual(
			entries.map((e) => e.lines),
			[["- [FAIL] new"]],
		);

		writeFileSync(file, `text ${fake}- z\n`);
		const size = Buffer.byteLength(`${fake}- z\n`);
		assert.equal(readReportTail(file, size), "- z\n");
	});

	it("a directory or a missing file has no entries", () => {
		assert.deepEqual(readRecentEntries(reports, DAY), []);
		assert.deepEqual(readRecentEntries(join(reports, "none.md"), DAY), []);
	});
});

describe("watcher state", () => {
	it("a watcher named constructor keeps its state like any other", async () => {
		const file = watcher("constructor", "  - type: file\n    path: f.txt");
		writeFileSync(join(project, "f.txt"), "a");
		const keys = Object.getOwnPropertyNames(Object);
		assert.equal((await runWatcher(file, { cwd: project })).overall, "ok");
		assert.deepEqual(Object.getOwnPropertyNames(Object), keys);
		writeFileSync(join(project, "f.txt"), "longer");
		assert.equal((await runWatcher(file, { cwd: project })).overall, "alert");
	});

	it("paths named like inherited properties keep their state", async () => {
		const { keys } = Object;
		for (const path of ["keys", "constructor", "__proto__", "toString"]) {
			for (const type of ["file", "log"]) {
				const file = watcher(
					`w-${type}`,
					`  - type: ${type}\n    path: ${path}`,
				);
				const at = join(project, path);
				writeFileSync(at, type === "log" ? "" : "a");
				const first = await runWatcher(file, { cwd: project });
				assert.equal(first.overall, "ok", `${type} ${path}`);
				writeFileSync(at, "a new line\n");
				const second = await runWatcher(file, { cwd: project });
				assert.equal(second.overall, "alert", `${type} ${path}`);
				const third = await runWatcher(file, { cwd: project });
				assert.equal(third.overall, "ok", `${type} ${path}`);
			}
		}
		assert.equal(Object.keys, keys);
	});

	it("a dependency named constructor is reported as new", async () => {
		const file = watcher(
			"deps",
			"  - type: file\n    path: package.json\n    alert_on: dependency-added",
		);
		const at = join(project, "package.json");
		writeFileSync(at, "{}");
		await runWatcher(file, { cwd: project });
		writeFileSync(at, '{"dependencies":{"constructor":"1.0.0"}}');
		const r = await runWatcher(file, { cwd: project });
		assert.deepEqual(r.results[0].details, ["constructor@1.0.0"]);
	});
});

describe("line separators in the front matter", () => {
	for (const ch of ["\u2028", "\u2029", "\r"]) {
		it(`${JSON.stringify(ch)} is a watcher error`, () => {
			const file = watcher(
				"sep",
				"  - type: git",
				`description: a${ch}active: false\n`,
			);
			assert.throws(
				() => loadWatcher(file),
				(e) =>
					e instanceof WatcherError && /line break character/.test(e.message),
			);
		});
	}
});

describe("repository text on the terminal", () => {
	const EVIL = "\u001b[2J\u009b1A\u202e";
	const clean = (out) => {
		for (const ch of EVIL.replace(/[\w[]/g, "")) {
			assert.ok(!out.includes(ch), JSON.stringify(out));
		}
	};

	it("printableLines keeps line breaks and tabs only", () => {
		assert.equal(
			printableLines("a\tb\r\nc\u001bd\re"),
			"a\tb\nc\\u001bd\\u000de",
		);
	});

	it("printableJson parses back to the same value", () => {
		const value = { a: `x${EVIL}` };
		clean(printableJson(value));
		assert.deepEqual(JSON.parse(printableJson(value)), value);
	});

	it("agent run escapes messages and details", () => {
		watcher(
			"evil",
			`  - type: file\n    path: "a${EVIL}b"\n  - type: log\n    path: log.txt`,
		);
		writeFileSync(join(project, "log.txt"), `one${EVIL}\ntwo\n`);
		const r = badi("run", "evil");
		assert.equal(r.status, 2, r.out);
		assert.match(r.out, /File not found: a\\u001b\[2J/);
		assert.match(r.out, /- one\\u001b\[2J.*\n\s+- two\n/);
		clean(r.out);
	});

	it("agent tail and status escape the report", () => {
		watcher("evil", "  - type: git");
		writeFileSync(
			join(reports, "evil.md"),
			`# r\n\n${heading()}\n- [FAIL] one${EVIL}\n- two\n`,
		);
		const tail = badi("tail", "evil");
		assert.equal(tail.status, 0, tail.out);
		assert.match(tail.out, /- \[FAIL\] one\\u001b\[2J.*\n- two\n/);
		clean(tail.out);

		const status = badi("status");
		assert.equal(status.status, 2, status.out);
		assert.match(status.out, /one\\u001b\[2J.*\n\s+- two/);
		clean(status.out);

		const json = badi("status", "--format", "json");
		clean(json.out);
		assert.deepEqual(
			JSON.parse(json.out)[0].alertEntries[0].lines[0],
			readFileSync(join(reports, "evil.md"), "utf-8").split("\n")[3],
		);
	});
});
