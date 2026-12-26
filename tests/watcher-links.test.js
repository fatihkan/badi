// Links in a project, seen by `badi agent`: nothing behind one is listed, read
// or run, and a watcher whose report cannot be reached stays visible.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const IS_LINK = /is a symbolic link; badi does not follow links/;

let base;
let project;
let watchers;
let reports;
beforeEach(() => {
	base = realpathSync.native(mkdtempSync(join(tmpdir(), "badi-wlinks-")));
	project = join(base, "project");
	watchers = join(project, ".claude", "watchers");
	reports = join(project, ".claude", "workspace", "watcher-reports");
	for (const d of [watchers, reports, join(base, "home"), join(base, "bin")]) {
		mkdirSync(d, { recursive: true });
	}
	writeFileSync(join(project, "seen.txt"), "here\n");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

// The PATH is an empty directory and the home is private: no scheduler of this
// machine is within reach.
function agent(...args) {
	const env = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key.toLowerCase() === "path") delete env[key];
	}
	const home = join(base, "home");
	return spawnSync(process.execPath, [CLI, "agent", ...args], {
		cwd: project,
		encoding: "utf-8",
		timeout: 30000,
		env: {
			...env,
			PATH: join(base, "bin"),
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			BADI_STATE_HOME: join(base, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
		},
	});
}

function watcher(dir, name, path = "seen.txt") {
	const file = join(dir, `${name}.md`);
	writeFileSync(
		file,
		`---\nname: ${name}\nevery: 15m\nwatch:\n  - type: file\n    path: "${path}"\n---\n`,
	);
	return file;
}

describe("a watcher whose report is behind a link", {
	skip: process.platform === "win32",
}, () => {
	for (const [where, link] of [
		[
			"the report",
			() => {
				writeFileSync(join(reports, "shared.md"), "shared\n");
				symlinkSync("shared.md", join(reports, "failing.md"));
			},
		],
		[
			"a directory above it",
			() => {
				renameSync(reports, join(base, "elsewhere"));
				symlinkSync(join(base, "elsewhere"), reports);
			},
		],
	]) {
		it(`${where}: status lists it with the reason and exits non-zero`, () => {
			watcher(watchers, "failing", "missing.txt");
			link();
			const text = agent("status");
			assert.equal(text.status, 2, text.stdout);
			assert.match(text.stdout, /failing\s+!! 1 alerts/);
			assert.match(text.stdout, IS_LINK);
			assert.doesNotMatch(text.stdout, /No registered watcher/);

			const json = agent("status", "--format", "json");
			assert.equal(json.status, 2);
			const [summary] = JSON.parse(json.stdout);
			assert.equal(summary.name, "failing");
			assert.equal(summary.alerts, 1);
			assert.match(summary.alertEntries[0].lines[0], IS_LINK);
		});

		it(`${where}: run refuses before any check has run`, () => {
			watcher(watchers, "failing", "missing.txt");
			link();
			const r = agent("run", "failing");
			assert.equal(r.status, 1);
			assert.match(r.stderr, IS_LINK);
			assert.equal(r.stdout, "");
			// the checks keep their state here once they have run
			assert.equal(
				existsSync(join(base, "state", "watcher-state.json")),
				false,
			);
		});
	}

	it("a report that cannot be written does not hide the results", () => {
		watcher(watchers, "failing", "missing.txt");
		mkdirSync(join(reports, "failing.md"));
		const r = agent("run", "failing");
		assert.equal(r.status, 1);
		assert.match(r.stdout, /failing: 1 checks\n\s+\[fail\] file:/);
		assert.match(r.stderr, /failing\.md is not a regular file/);
	});

	it("an unreachable report beside an ordinary alert: status in json exits 2", () => {
		// The watcher names another report, and its default one has an alert.
		const file = watcher(watchers, "failing", "missing.txt");
		assert.equal(agent("run", "failing").status, 2);
		writeFileSync(
			file,
			readFileSync(file, "utf-8").replace(
				"every:",
				"report_to: .claude/workspace/watcher-reports/other.md\nevery:",
			),
		);
		symlinkSync("nowhere.md", join(reports, "other.md"));
		const r = agent("status", "--format", "json");
		assert.equal(r.status, 2, r.stderr);
		assert.equal(JSON.parse(r.stdout)[0].alerts, 2);
	});
});

describe("a report that is there and cannot be read", () => {
	const alertThen = (change) => () => {
		watcher(watchers, "failing", "missing.txt");
		assert.equal(agent("run", "failing").status, 2);
		change(join(reports, "failing.md"));
	};
	const noModes = process.platform === "win32" || process.getuid?.() === 0;
	for (const [what, prepare, skip] of [
		["mode 000", alertThen((report) => chmodSync(report, 0o000)), noModes],
		[
			"a directory at its name",
			alertThen((report) => {
				rmSync(report);
				mkdirSync(report);
			}),
			false,
		],
		[
			"the default report of a watcher file that does not load",
			() => {
				writeFileSync(join(watchers, "failing.md"), "no front matter\n");
				mkdirSync(join(reports, "failing.md"));
			},
			false,
		],
	]) {
		it(`${what}: an alert, exit 2 in text and in json`, { skip }, () => {
			prepare();
			const reason =
				/report_to: \.claude\/workspace\/watcher-reports\/failing\.md (cannot be read \(\w+\)|is not a regular file)/;
			const text = agent("status");
			assert.equal(text.status, 2, text.stdout);
			assert.match(text.stdout, /failing\s+!! 1 alerts/);
			assert.match(text.stdout, reason);

			const json = agent("status", "--format", "json");
			assert.equal(json.status, 2, json.stderr);
			const [summary] = JSON.parse(json.stdout);
			assert.equal(summary.alerts, 1);
			assert.match(summary.alertEntries[0].lines[0], reason);
		});
	}

	it("a report that does not exist yet is no alert", () => {
		watcher(watchers, "fresh");
		const text = agent("status");
		assert.equal(text.status, 0, text.stderr);
		assert.match(text.stdout, /fresh\s+OK {2}\(total 0 reports\)/);
		const json = agent("status", "--format", "json");
		assert.equal(json.status, 0, json.stderr);
		assert.equal(JSON.parse(json.stdout)[0].alerts, 0);
	});
});

describe("exit code of status when every report can be reached", () => {
	it("no alert: 0 in text and in json", () => {
		watcher(watchers, "calm");
		assert.equal(agent("status").status, 0);
		const r = agent("status", "--format", "json");
		assert.equal(r.status, 0, r.stderr);
		assert.equal(JSON.parse(r.stdout)[0].alerts, 0);
	});

	it("an alert recorded in the report: 2 in text, 0 in json", () => {
		watcher(watchers, "failing", "missing.txt");
		assert.equal(agent("run", "failing").status, 2);
		const text = agent("status");
		assert.equal(text.status, 2, text.stderr);
		assert.match(text.stdout, /failing\s+!! 1 alerts/);
		const json = agent("status", "--format", "json");
		assert.equal(json.status, 0, json.stderr);
		assert.equal(JSON.parse(json.stdout)[0].alerts, 1);
	});

	it("a pipe gets all of a long json output", () => {
		watcher(watchers, "failing", "missing.txt");
		assert.equal(agent("run", "failing").status, 2);
		const report = join(reports, "failing.md");
		const entry = readFileSync(report, "utf-8").match(/^## [\s\S]*/m)[0];
		writeFileSync(report, `${entry}\n`.repeat(2000));
		const r = agent("status", "--format", "json");
		assert.equal(r.status, 0, r.stderr);
		assert.ok(r.stdout.length > 200_000, String(r.stdout.length));
		assert.equal(JSON.parse(r.stdout)[0].alerts, 2000);
	});
});

describe("watchers behind a link", {
	skip: process.platform === "win32",
}, () => {
	const commands = [
		["list"],
		["status"],
		["status", "--format", "json"],
		["run", "secretive"],
		["tail", "secretive"],
		["install", "secretive", "--yes"],
		["install", "secretive", "--dry-run"],
	];

	for (const rel of [".claude/watchers", ".claude"]) {
		it(`${rel} as a link: refused, and nothing behind it is shown or run`, () => {
			watcher(watchers, "secretive");
			// inside the project: the rule does not depend on where a link leads
			renameSync(join(project, rel), join(project, "moved"));
			symlinkSync(join(project, "moved"), join(project, rel));
			for (const args of commands) {
				const r = agent(...args);
				const label = `${args.join(" ")}: ${r.stdout}${r.stderr}`;
				assert.equal(r.status, 1, label);
				assert.match(r.stderr, IS_LINK, label);
				assert.equal(r.stdout, "", label);
				assert.doesNotMatch(r.stderr, /seen\.txt|secretive/, label);
			}
			assert.equal(existsSync(join(base, "state", "watcher-pins")), false);
		});
	}

	it("a single linked file is refused; the watchers beside it still work", () => {
		watcher(watchers, "calm");
		const target = watcher(base, "secretive");
		symlinkSync(target, join(watchers, "secretive.md"));

		const list = agent("list");
		assert.match(list.stdout, /calm\s+\[not installed\]/);
		assert.match(list.stdout, /secretive {2}\(refused: .*is a symbolic link/);
		assert.doesNotMatch(list.stdout, /secretive .*1 watch/);

		const status = agent("status");
		assert.equal(status.status, 2, status.stdout);
		assert.match(status.stdout, /calm\s+OK/);
		assert.match(status.stdout, /secretive\s+!! 1 alerts/);
		assert.match(status.stdout, IS_LINK);
		assert.equal(agent("status", "--format", "json").status, 2);

		for (const args of commands.slice(3)) {
			const r = agent(...args);
			assert.equal(r.status, 1, args.join(" "));
			assert.match(r.stderr, IS_LINK);
			assert.equal(r.stdout, "");
		}
		assert.match(readFileSync(target, "utf-8"), /name: secretive/);
	});

	it("status escapes the name of a linked file", () => {
		symlinkSync("nowhere", join(watchers, "odd\u001b[2K.md"));
		const r = agent("status");
		assert.equal(r.status, 2);
		assert.match(r.stdout, /"odd\\u001b\[2K"\s+!! 1 alerts/);
		assert.equal(r.stdout.includes("\u001b[2K"), false);
	});
});
