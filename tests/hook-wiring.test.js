// How settings.json calls the hook scripts: `badi update` brings registrations
// written by an older badi up to date, `badi doctor` reports the ones that do
// not run, and neither can be steered by what the file holds.
//
// Refreshed scripts are no protection while settings.json still calls the .sh
// hooks of v1.0 to v1.22, and both commands used to report success in that state.
// The second half covers the link-free writes of the harness adapters.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	guardFindings,
	HOOK_REWRITES,
	hookCommand,
	hookTimeout,
	isUnanchored,
	rewriteSettingsText,
	surveyHooks,
} from "../lib/harnesses/_hook-wiring.js";
import agents from "../lib/harnesses/agents.js";
import claude from "../lib/harnesses/claude.js";
import cursor from "../lib/harnesses/cursor.js";
import gemini from "../lib/harnesses/gemini.js";
import { HARNESSES } from "../lib/harnesses/index.js";
import qwen, { translateSettings } from "../lib/harnesses/qwen.js";
import windsurf from "../lib/harnesses/windsurf.js";

const PKG_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const CLI = join(PKG_ROOT, "bin", "badi.js");
const SRC = join(PKG_ROOT, ".claude");
const SHIPPED_TEXT = readFileSync(join(SRC, "settings.json"), "utf-8");
const SHIPPED = JSON.parse(SHIPPED_TEXT);
const POSIX = process.platform !== "win32";
const LINKS = { skip: !POSIX && "symbolic links need a privilege on Windows" };

const boxes = [];
after(() => {
	for (const box of boxes) rmSync(box, { recursive: true, force: true });
});

function sandbox() {
	const box = mkdtempSync(join(tmpdir(), "badi-wiring-"));
	boxes.push(box);
	const s = {
		home: join(box, "home"),
		project: join(box, "project"),
		outside: join(box, "outside"),
	};
	for (const dir of Object.values(s)) mkdirSync(dir);
	s.settings = join(s.project, ".claude", "settings.json");
	s.backups = join(s.project, ".claude", "backups");
	return s;
}

function badi(s, ...args) {
	const res = spawnSync(process.execPath, [CLI, ...args], {
		cwd: s.project,
		encoding: "utf-8",
		timeout: 60000,
		env: {
			...process.env,
			HOME: s.home,
			USERPROFILE: s.home,
			XDG_CONFIG_HOME: join(s.home, "xdg"),
			BADI_STATE_HOME: join(s.home, "state"),
			BADI_PREFS_HOME: s.home,
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			FORCE_COLOR: "0",
			PATH: join(s.home, "no-such-bin"),
		},
	});
	return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

const update = (s, ...args) =>
	badi(s, "update", "--harness", "claude", ...args);
const doctor = (s) => badi(s, "doctor", "--harness", "claude");

/** guardFindings() for the given settings, without the file names. */
const findings = (...list) =>
	guardFindings(list.map((settings) => ({ rel: "settings.json", settings })));

/** A project installed by this badi whose settings.json is then replaced. */
function installed(settings) {
	const s = sandbox();
	claude.install({ target: s.project, src: SRC });
	if (settings !== undefined) writeFileSync(s.settings, settings);
	return s;
}

function snapshot(root) {
	const out = {};
	for (const e of readdirSync(root, { withFileTypes: true, recursive: true })) {
		// parentPath is missing on Node 20.11.
		const path = join(e.parentPath ?? e.path, e.name);
		out[relative(root, path)] = e.isFile()
			? readFileSync(path, "base64")
			: e.isDirectory()
				? "dir"
				: "link";
	}
	return out;
}

const hookBackups = (s) =>
	existsSync(s.backups)
		? readdirSync(s.backups).filter((n) => n.startsWith("hooks-before-update-"))
		: [];

const command = (cmd, timeout) => ({
	type: "command",
	command: cmd,
	...(timeout === undefined ? {} : { timeout }),
});
const sh = (name, timeout) => command(`bash .claude/hooks/${name}.sh`, timeout);
const rel = (name, timeout) =>
	command(`node .claude/hooks/${name}.mjs`, timeout);
const now = (name, timeout) => command(hookCommand(name), timeout);
const bash = (...hooks) => ({
	hooks: { PreToolUse: [{ matcher: "Bash", hooks }] },
});

// ─── The settings.json files badi has shipped ───

function template({
	form = sh,
	indent = 2,
	usage = "Bash|Write|Edit",
	audit = 15000,
	plan = false,
	sessions = ["new", "resumed"],
	end = "\n",
}) {
	const group = (matcher, ...hooks) => ({ matcher, hooks });
	const hooks = {
		PreToolUse: [
			group("Bash", form("guard-bash", 5000), form("branch-guard", 3000)),
			group(
				"Write|Edit|NotebookEdit",
				form("backup-before-write", 3000),
				form("completeness-gate", 5000),
			),
		],
		PostToolUse: [
			group("Write|Edit|NotebookEdit", form("log-changes", 3000)),
			...(usage === null ? [] : [group(usage, form("track-usage", 3000))]),
		],
		PostToolUseFailure: [group("", form("log-failures", 3000))],
		PreCompact: [group("", form("pre-compact-handoff", 5000))],
		SessionStart: [
			group(
				sessions[0],
				form("session-reset", 3000),
				form("dependency-audit", audit),
			),
			group(sessions[1], form("post-compact-resume", 10000)),
		],
		Stop: [group("", form("log-stop-verdict", 5000))],
		...(plan
			? { UserPromptSubmit: [group("", form("inject-active-plan", 2000))] }
			: {}),
	};
	return JSON.stringify({ hooks }, null, indent) + end;
}

// `blob` is the id git gives the file that was shipped, so the text built here
// is known to be that file, byte for byte.
const TEMPLATES = {
	"v1.0.0": {
		blob: "32e815dd0842541d4b794b8d3cfeb1c39481139a",
		text: template({ usage: null }),
	},
	"v1.1.0": {
		blob: "1b8d24d058666f7c6b599a6bba9b2e75a2ee6a75",
		text: template({ usage: "" }),
	},
	"v1.3.0": {
		blob: "fab39ec9699875a55f8da2378611172e03d4799f",
		text: template({}),
	},
	"v1.11.0": {
		blob: "14823202ed8421968a4144e0525205b624fb6dce",
		text: template({ indent: "\t" }),
	},
	"v1.22.0 (development)": {
		blob: "61e323c2caef55ac3ede81c9ba425a95eb3c74eb",
		text: template({ indent: "\t", form: rel }),
	},
	"v1.22.1": {
		blob: "750c34e7d597340c05bda8a2217ba6d27f226cd7",
		text: template({ indent: "\t", form: rel, audit: 30000 }),
	},
	"v1.30.0": {
		blob: "9483f36b95fd89ace59cc1bab05cf79dc5e14d3d",
		text: template({ indent: "\t", form: rel, audit: 30000, plan: true }),
	},
	"v1.34.2": {
		blob: "f59fca7500bc2741662664aae45f53c2303f9afe",
		text: template({ indent: "\t", form: now, audit: 30000, plan: true }),
	},
	"v1.37.0": {
		blob: "e6a21509738cb4364bd18cc760ae4183ca7d98c2",
		text: template({
			indent: "\t",
			form: now,
			audit: 30000,
			plan: true,
			sessions: ["startup|clear", "resume|compact"],
		}),
	},
};
const LEGACY = TEMPLATES["v1.3.0"].text;

describe("the table and the shipped settings.json", () => {
	const shipped = surveyHooks(SHIPPED);

	it("agree on command, event and timeout of every hook", () => {
		for (const h of shipped) {
			assert.equal(h.kind, "current", h.where);
			assert.equal(h.hook.command, hookCommand(h.name));
			assert.equal(h.hook.timeout, hookTimeout(h.name), h.name);
			for (const r of HOOK_REWRITES.filter((x) => x.name === h.name)) {
				assert.equal(r.event, h.event);
				assert.equal(r.to, h.hook.command);
			}
		}
		// skill-router is opt-in (`badi skills auto on`), all others are wired.
		const names = [...new Set(HOOK_REWRITES.map((r) => r.name))];
		assert.deepEqual(
			names.filter((n) => !shipped.some((h) => h.name === n)),
			["skill-router"],
		);
		for (const n of names) {
			assert.ok(existsSync(join(SRC, "hooks", `${n}.mjs`)), n);
		}
	});

	it("hold 13 .sh commands and 14 relative .mjs commands, exact strings only", () => {
		const from = HOOK_REWRITES.map((r) => r.from);
		assert.equal(from.filter((c) => /^bash .*\.sh$/.test(c)).length, 13);
		assert.equal(from.filter((c) => /^node .*\.mjs$/.test(c)).length, 14);
		assert.equal(new Set(from).size, 27);
	});

	it("give timeouts in seconds, above the hooks' own budgets", () => {
		for (const h of shipped) {
			assert.ok(h.hook.timeout >= 15 && h.hook.timeout <= 600, h.name);
		}
		assert.ok(hookTimeout("dependency-audit") >= 60);
	});
});

describe("rewriteSettingsText", () => {
	for (const [version, { blob, text }] of Object.entries(TEMPLATES)) {
		it(`migrates the template of ${version}`, () => {
			const id = createHash("sha1")
				.update(`blob ${Buffer.byteLength(text)}\0${text}`)
				.digest("hex");
			assert.equal(id, blob);

			const r = rewriteSettingsText(text);

			assert.equal(r.error, null);
			const survey = surveyHooks(JSON.parse(r.text));
			assert.ok(survey.every((h) => h.kind === "current"));
			for (const h of survey) {
				assert.equal(h.hook.timeout, hookTimeout(h.name));
			}
			assert.deepEqual(
				JSON.parse(r.text).hooks.SessionStart.map((g) => g.matcher),
				["startup|clear", "resume|compact"],
			);
			// Only lines that hold a changed value differ.
			const before = text.split("\n");
			const after = r.text.split("\n");
			assert.equal(after.length, before.length);
			const changed = before.filter((line, i) => line !== after[i]);
			assert.equal(changed.length, r.changes.length);
			assert.ok(
				changed.every((l) => /^\s*"(command|timeout|matcher)": /.test(l)),
			);
			assert.deepEqual(rewriteSettingsText(r.text), {
				text: r.text,
				changes: [],
				error: null,
			});
		});
	}

	it("the last template becomes the shipped file", () => {
		assert.equal(
			rewriteSettingsText(TEMPLATES["v1.37.0"].text).text,
			SHIPPED_TEXT,
		);
	});

	it("keeps CRLF, tabs, spacing, key order and a missing final newline", () => {
		const text =
			'{ "zeta" : 1,\r\n\t"hooks":{"PreToolUse":[ {"hooks":[{"timeout":7 ,"command" :"bash .claude/hooks/guard-bash.sh","type":"command"}],\r\n\t\t"matcher":"Bash"}]},\r\n    "alpha": [1.50, 1e2, "\\u00e9"] }';
		const r = rewriteSettingsText(text);
		assert.equal(r.error, null);
		assert.equal(
			r.text,
			text.replace(
				'"bash .claude/hooks/guard-bash.sh"',
				JSON.stringify(hookCommand("guard-bash")),
			),
		);
	});

	it("leaves custom hooks, permissions and env alone, also when they hold the old text", () => {
		const old = "bash .claude/hooks/guard-bash.sh";
		const settings = {
			permissions: { allow: [`Bash(${old})`, old] },
			env: { command: old, HOOK: old },
			command: old,
			hooks: {
				...bash(command("npm run lint", 3000), sh("guard-bash", 5000)).hooks,
				description: old,
			},
			other: { hooks: { PreToolUse: [{ hooks: [sh("guard-bash")] }] } },
		};
		const text = JSON.stringify(settings, null, 3);
		const r = rewriteSettingsText(text);
		settings.hooks.PreToolUse[0].hooks[1] = now("guard-bash", 30);
		assert.equal(r.text, JSON.stringify(settings, null, 3));
		assert.equal(r.changes.length, 2);
	});

	const nearMisses = {
		"a shell suffix": command("bash .claude/hooks/guard-bash.sh; id"),
		"an extra argument": command("bash .claude/hooks/guard-bash.sh x"),
		"a detour": command("bash .claude/hooks/../x/guard-bash.sh"),
		"an absolute path": command("bash /tmp/.claude/hooks/guard-bash.sh"),
		"extra space": command("bash  .claude/hooks/guard-bash.sh"),
		"a trailing newline": command("bash .claude/hooks/guard-bash.sh\n"),
		"exec form": { ...sh("guard-bash"), args: [] },
		"another shell": { ...sh("guard-bash"), shell: "powershell" },
		"another event's hook": sh("log-changes"),
	};
	for (const [what, hook] of Object.entries(nearMisses)) {
		it(`does not touch ${what}, and still counts it as an old hook`, () => {
			const text = JSON.stringify(bash({ ...hook, timeout: 5000 }));
			assert.equal(rewriteSettingsText(text).text, text);
			assert.match(surveyHooks(JSON.parse(text))[0].kind, /^legacy/);
		});
	}

	it("compares the decoded string, so an escaped spelling is rewritten", () => {
		const text = JSON.stringify(bash(sh("guard-bash"))).replace(
			"bash .claude",
			"\\u0062ash \\u002eclaude",
		);
		const r = rewriteSettingsText(text);
		assert.equal(r.text, JSON.stringify(bash(now("guard-bash"))));
	});

	it("refuses duplicate keys and deep nesting when there is something to change", () => {
		const good = JSON.stringify(bash(sh("guard-bash"))).slice(1, -1);
		const deep = `"x":${"[".repeat(5000)}${"]".repeat(5000)}`;
		for (const [text, error] of [
			[`{${good},${good}}`, /same key twice/],
			[`{"a":{"b":1,"\\u0062":2},${good}}`, /same key twice/],
			[`{${deep},${good}}`, /nested too deeply/],
		]) {
			const r = rewriteSettingsText(text);
			assert.match(r.error, error);
			assert.equal(r.text, text);
			assert.deepEqual(r.changes, []);
		}
		// Nothing to do: such a file is none of badi's business.
		assert.equal(rewriteSettingsText('{"a":1,"a":2}').error, null);
	});

	it("__proto__ and other inherited names are plain keys", () => {
		const text = `{"__proto__":${JSON.stringify(bash(sh("guard-bash")))},"hooks":{"__proto__":[{"hooks":[${JSON.stringify(sh("guard-bash"))}]}],"constructor":[{"matcher":"new","hooks":[]}],"PreToolUse":[{"__proto__":{"a":1},"hooks":[${JSON.stringify(sh("guard-bash"))}]}]}}`;
		const r = rewriteSettingsText(text);
		assert.equal(r.error, null);
		assert.equal(r.changes.length, 1);
		const last = text.lastIndexOf('"bash .claude');
		assert.equal(
			r.text,
			text.slice(0, last) +
				text
					.slice(last)
					.replace(
						'"bash .claude/hooks/guard-bash.sh"',
						JSON.stringify(hookCommand("guard-bash")),
					),
		);
		assert.equal({}.a, undefined);
	});

	it("survives hooks of any shape", () => {
		for (const hooks of [
			null,
			[],
			"x",
			{ PreToolUse: {} },
			{ PreToolUse: [null, 1, { hooks: null }, { hooks: [null, "x", []] }] },
			{
				SessionStart: [null, { matcher: "new" }, { matcher: "new", hooks: [] }],
			},
			{ SessionStart: [{ matcher: "new", hooks: [null] }] },
		]) {
			const text = JSON.stringify({ hooks });
			assert.deepEqual(rewriteSettingsText(text), {
				text,
				changes: [],
				error: null,
			});
		}
	});

	it("a SessionStart group with anything else in it keeps its matcher", () => {
		for (const extra of [command("echo mine"), sh("session-reset; id"), null]) {
			const settings = {
				hooks: {
					SessionStart: [
						{ matcher: "new", hooks: [sh("session-reset"), extra] },
						{ matcher: "resumed", hooks: [rel("post-compact-resume")] },
					],
				},
			};
			const after = JSON.parse(
				rewriteSettingsText(JSON.stringify(settings)).text,
			).hooks.SessionStart;
			assert.equal(after[0].matcher, "new");
			assert.equal(after[0].hooks[0].command, hookCommand("session-reset"));
			assert.deepEqual(after[0].hooks[1], extra);
			assert.equal(after[1].matcher, "resume|compact");
		}
	});

	it("changes a timeout only on a badi hook and only from an old template value", () => {
		const hooks = [
			now("guard-bash", 5000),
			now("branch-guard", 4000),
			now("branch-guard", 20),
			command("npm run lint", 5000),
		];
		const after = JSON.parse(
			rewriteSettingsText(JSON.stringify(bash(...hooks))).text,
		).hooks.PreToolUse[0].hooks;
		assert.deepEqual(
			after.map((h) => h.timeout),
			[30, 4000, 20, 5000],
		);
	});

	it("does not point a registration at a script that is not in place", () => {
		const text = JSON.stringify(bash(sh("guard-bash", 5000)));
		assert.equal(rewriteSettingsText(text, () => false).text, text);
	});
});

describe("badi update", () => {
	it("moves an old project to the current hooks and says what it did", () => {
		const s = sandbox();
		mkdirSync(join(s.project, ".claude", "hooks"), { recursive: true });
		writeFileSync(s.settings, LEGACY);
		writeFileSync(
			join(s.project, ".claude", "hooks", "guard-bash.sh"),
			"# old\n",
		);
		const before = doctor(s);
		assert.equal(before.status, 1);

		const r = update(s);

		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /Update complete!/);
		assert.equal(
			readFileSync(s.settings, "utf-8"),
			rewriteSettingsText(LEGACY).text,
		);
		assert.ok(
			r.out.includes(
				`PreToolUse: guard-bash command: bash .claude/hooks/guard-bash.sh -> ${hookCommand("guard-bash")}`,
			),
			r.out,
		);
		assert.match(r.out, /SessionStart: matcher: new -> startup\|clear/);
		assert.match(r.out, /guard-bash timeout: 5000 -> 30/);
		assert.match(
			r.out,
			/hooks that never ran before will run.*dependency audit, which contacts the package registry once a day/,
		);
		assert.match(r.out, /old \.sh files .* no longer used and can be deleted/);
		assert.match(r.out, /Available, not added: the inject-active-plan hook/);
		assert.match(r.out, /Start a new Claude Code session/);
		// The old script itself is left for the user to delete.
		assert.ok(existsSync(join(s.project, ".claude", "hooks", "guard-bash.sh")));

		// No script differed, so the directory exists for the settings alone.
		const [name, ...more] = hookBackups(s);
		assert.deepEqual(more, []);
		const copy = join(s.backups, name, "settings.json");
		assert.deepEqual(readdirSync(dirname(copy)), ["settings.json"]);
		assert.equal(readFileSync(copy, "utf-8"), LEGACY);
		if (POSIX) assert.equal(lstatSync(copy).mode & 0o777, 0o600);
		assert.ok(r.out.includes(name), r.out);
		assert.equal(
			readFileSync(join(s.backups, ".gitignore"), "utf-8").includes("*"),
			true,
		);

		const healthy = doctor(s);
		assert.equal(healthy.status, 0, healthy.out);
		assert.match(healthy.out, /OK {2}settings\.json calls the current hook/);
	});

	it("a second run changes nothing and saves nothing", () => {
		const s = installed(LEGACY);
		assert.equal(update(s).status, 0);
		const once = snapshot(s.project);
		const r = update(s);
		assert.equal(r.status, 0, r.out);
		assert.deepEqual(snapshot(s.project), once);
		assert.match(r.out, /No new files added/);
	});

	it("uses one backup directory for the hook scripts and the settings", () => {
		const s = installed(LEGACY);
		const hook = join(s.project, ".claude", "hooks", "guard-bash.mjs");
		writeFileSync(hook, "// stale\n");
		assert.equal(update(s).status, 0);
		const [name, ...more] = hookBackups(s);
		assert.deepEqual(more, []);
		assert.deepEqual(readdirSync(join(s.backups, name)).sort(), [
			"guard-bash.mjs",
			"settings.json",
		]);
	});

	it("--dry-run prints the same list and writes nothing", () => {
		const s = installed(LEGACY);
		const before = snapshot(s.project);
		const dry = update(s, "--dry-run");
		assert.equal(dry.status, 0, dry.out);
		assert.deepEqual(snapshot(s.project), before);
		assert.match(dry.out, /would be brought up to date/);
		const list = (out) => out.split("\n").filter((l) => l.includes(" -> "));
		assert.ok(list(dry.out).length > 20);
		assert.deepEqual(list(dry.out), list(update(s).out));
	});

	it("keeps the mode of settings.json", { skip: !POSIX }, () => {
		const s = installed();
		rmSync(s.settings);
		writeFileSync(s.settings, LEGACY, { mode: 0o600 });
		assert.equal(update(s).status, 0);
		assert.equal(lstatSync(s.settings).mode & 0o777, 0o600);
	});

	it("an old hook in a form it does not know: warned by position, text not printed, exit 1", () => {
		const secret = "marker-in-command";
		const text = JSON.stringify(
			bash(
				sh("branch-guard", 3000),
				command(
					`bash .claude/hooks/guard-bash.sh --t=${secret} \u001b]0;x\u0007`,
				),
			),
		);
		const s = installed(text);
		const r = update(s);
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /hooks\.PreToolUse\[0\]\.hooks\[1\] still runs an old/);
		assert.match(r.out, /Update incomplete: \.claude\/settings\.json/);
		assert.doesNotMatch(r.out, /Update complete!/);
		assert.ok(!r.out.includes(secret));
		assert.ok(!r.out.includes("\u001b]0;"));
		const [known, unknown] = JSON.parse(readFileSync(s.settings, "utf-8")).hooks
			.PreToolUse[0].hooks;
		assert.deepEqual(known, now("branch-guard", 30));
		assert.deepEqual(unknown, JSON.parse(text).hooks.PreToolUse[0].hooks[1]);
		// Neither does the doctor, nor an event name.
		writeFileSync(
			s.settings,
			`{"hooks":{"\\u001b]0;${secret}":[{"hooks":[${JSON.stringify(sh("guard-bash"))}]}]}}`,
		);
		for (const run of [update, doctor]) {
			const again = run(s);
			assert.equal(again.status, 1, again.out);
			assert.ok(!again.out.includes(secret) && !again.out.includes("\u001b]"));
		}
	});

	it("a relative command it does not know is a warning, not a failure", () => {
		const s = installed(
			JSON.stringify(bash(command("node .claude/hooks/guard-bash.mjs --x"))),
		);
		const r = update(s);
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /hooks\[0\] runs a badi hook by a relative path/);
	});

	it("says when a hook ended up registered twice", () => {
		const s = installed(
			JSON.stringify(bash(sh("guard-bash"), now("guard-bash"))),
		);
		assert.match(update(s).out, /registers guard-bash a second time/);
	});

	const unreadable = {
		"invalid JSON": [`${LEGACY}}`, /is not valid JSON/],
		"a byte order mark": [`\uFEFF${LEGACY}`, /byte order mark/],
		"bytes that are not UTF-8": [
			Buffer.concat([
				Buffer.from(LEGACY.slice(0, -3)),
				Buffer.from(',"x":"\xff"}', "latin1"),
			]),
			/is not valid JSON/,
		],
		"more than 1 MiB": [`${LEGACY}${" ".repeat(1024 * 1024)}`, /1 MiB/],
		"a JSON list": ["[]", /does not hold a JSON object/],
		"duplicate keys": [
			`{"a":1,"a":2,${LEGACY.trim().slice(1)}`,
			/same key twice/,
		],
	};
	for (const [what, [content, message]] of Object.entries(unreadable)) {
		it(`settings.json with ${what}: nothing written, exit 1`, () => {
			const s = installed(content);
			const before = snapshot(s.project);
			const r = update(s);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, message);
			assert.match(r.out, /Update incomplete/);
			assert.deepEqual(snapshot(s.project), before);
		});
	}

	it(
		"settings.json that is a link or a directory: nothing read or written, exit 1",
		LINKS,
		() => {
			const s = installed();
			const theirs = join(s.outside, "theirs.json");
			writeFileSync(theirs, LEGACY);
			rmSync(s.settings);
			symlinkSync(theirs, s.settings);
			for (const args of [[], ["--force"], ["--dry-run"]]) {
				const r = update(s, ...args);
				assert.equal(r.status, 1, r.out);
				assert.match(r.out, /\.claude\/settings\.json is a symbolic link/);
				assert.equal(readFileSync(theirs, "utf-8"), LEGACY);
				assert.ok(lstatSync(s.settings).isSymbolicLink());
				assert.doesNotMatch(r.out, / -> node/);
			}
			assert.deepEqual(hookBackups(s), []);
			assert.equal(doctor(s).status, 1);

			rmSync(s.settings);
			mkdirSync(s.settings);
			const r = update(s);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, /settings\.json is not a regular file/);
		},
	);

	it(
		"a linked backups directory: settings.json is not changed, exit 1",
		LINKS,
		() => {
			const s = installed(LEGACY);
			rmSync(s.backups, { recursive: true, force: true });
			symlinkSync(s.outside, s.backups);
			for (const args of [["--dry-run"], []]) {
				const r = update(s, ...args);
				assert.equal(r.status, 1, r.out);
				assert.match(r.out, /was not changed: the backup location/);
				assert.doesNotMatch(r.out, /to register it, add/);
				assert.equal(readFileSync(s.settings, "utf-8"), LEGACY);
				assert.deepEqual(readdirSync(s.outside), []);
			}
		},
	);

	it("hook scripts that were not refreshed: settings.json is not pointed at them", () => {
		const s = installed(LEGACY);
		const hooks = join(s.project, ".claude", "hooks");
		writeFileSync(join(hooks, "guard-bash.mjs"), "// newer\n");
		writeFileSync(join(hooks, ".badi-hooks-version"), "999.0.0\n");
		const r = update(s);
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /once the hook scripts could be refreshed/);
		assert.equal(readFileSync(s.settings, "utf-8"), LEGACY);
	});

	it("the .sh files are not called unused while settings.local.json runs one", () => {
		const s = installed(LEGACY);
		writeFileSync(
			join(s.project, ".claude", "settings.local.json"),
			JSON.stringify(bash(sh("guard-bash"))),
		);
		assert.doesNotMatch(update(s).out, /can be deleted/);
		const r = doctor(s);
		assert.equal(r.status, 1);
		assert.match(r.out, /settings\.local\.json: hooks\.PreToolUse\[0\]/);
		assert.match(r.out, /edit by hand/);
	});
});

// "onFailure": "block" needs a recent Claude Code, so the template does not
// carry it. A user may add it; it says nothing about which command runs.
describe("an entry that carries onFailure", () => {
	const withField = (hook) => ({ ...hook, onFailure: "block" });

	it("the shipped template does not use the field", () => {
		assert.doesNotMatch(SHIPPED_TEXT, /onFailure/);
	});

	it("is migrated like the same entry without it, and keeps the field", () => {
		for (const form of [sh, rel]) {
			const old = bash(
				withField(form("guard-bash", 5000)),
				withField(form("branch-guard", 5000)),
			);
			const s = installed(JSON.stringify(old, null, 2));

			const r = update(s);

			assert.equal(r.status, 0, r.out);
			assert.deepEqual(
				JSON.parse(readFileSync(s.settings, "utf-8")),
				bash(
					withField(now("guard-bash", 30)),
					withField(now("branch-guard", 30)),
				),
			);
			assert.doesNotMatch(update(s).out, / -> /);
		}
	});

	it("doctor reports exactly what it reports without the field", () => {
		const checks = (settings) => {
			const s = installed(JSON.stringify(settings));
			return claude.doctor({ target: s.project, src: SRC }).checks;
		};
		const marked = structuredClone(SHIPPED);
		for (const group of marked.hooks.PreToolUse) {
			group.hooks = group.hooks.map(withField);
		}
		const current = checks(marked);
		assert.deepEqual(current, checks(SHIPPED));
		assert.deepEqual(
			current.filter((c) => c.status === "fail"),
			[],
		);
		assert.equal(
			current.find((c) => /guard-bash and branch-guard/.test(c.label)).status,
			"pass",
		);
		assert.deepEqual(
			checks(bash(withField(sh("guard-bash", 5000)))),
			checks(bash(sh("guard-bash", 5000))),
		);
	});
});

describe("badi update --force", () => {
	it("saves settings.json and CLAUDE.md before it overwrites them, and names both", () => {
		const mine = '{"hooks":{},"env":{"A":"b"}}\n';
		const s = installed(mine);
		const claudeMd = join(s.project, "CLAUDE.md");
		writeFileSync(claudeMd, "# my project\n");

		const dry = update(s, "--force", "--dry-run");
		assert.match(dry.out, /Would be overwritten.*settings\.json, CLAUDE\.md/);
		assert.equal(readFileSync(claudeMd, "utf-8"), "# my project\n");
		assert.deepEqual(hookBackups(s), []);

		const r = update(s, "--force");
		assert.equal(r.status, 0, r.out);
		assert.match(
			r.out,
			/Claude Code, after a copy is saved: \.claude\/settings\.json, CLAUDE\.md/,
		);
		assert.match(
			r.out,
			/Overwritten, after a copy is saved: \.claude\/settings\.json, CLAUDE\.md/,
		);
		assert.equal(readFileSync(s.settings, "utf-8"), SHIPPED_TEXT);
		const [name, ...more] = hookBackups(s);
		assert.deepEqual(more, []);
		const dir = join(s.backups, name);
		assert.equal(readFileSync(join(dir, "settings.json"), "utf-8"), mine);
		assert.equal(
			readFileSync(join(dir, "CLAUDE.md"), "utf-8"),
			"# my project\n",
		);
		if (POSIX) {
			assert.equal(lstatSync(join(dir, "settings.json")).mode & 0o777, 0o600);
		}
		// Files that hold the package's content already need no copy.
		assert.equal(update(s, "--force").status, 0);
		assert.equal(hookBackups(s).length, 1);
	});

	it("overwrites nothing when the copies cannot be saved", LINKS, () => {
		const s = installed('{"mine":true}\n');
		symlinkSync(s.outside, s.backups);
		const before = snapshot(s.project);
		const r = update(s, "--force");
		assert.equal(r.status, 1, r.out);
		assert.deepEqual(snapshot(s.project), before);
		assert.deepEqual(readdirSync(s.outside), []);
	});

	it("leaves no backup behind when a linked directory stops it", LINKS, () => {
		const s = installed('{"mine":true}\n');
		const dir = join(s.project, ".claude", "agents");
		rmSync(dir, { recursive: true });
		symlinkSync(s.outside, dir);
		const before = snapshot(s.project);
		const r = update(s, "--force");
		assert.equal(r.status, 1, r.out);
		assert.deepEqual(snapshot(s.project), before);
	});

	it("does not write through a linked CLAUDE.md", LINKS, () => {
		const s = installed();
		const theirs = join(s.outside, "x.md");
		writeFileSync(theirs, "theirs");
		rmSync(join(s.project, "CLAUDE.md"));
		symlinkSync(theirs, join(s.project, "CLAUDE.md"));
		const r = update(s, "--force");
		assert.match(r.out, /CLAUDE\.md is a symbolic link: skipped/);
		assert.equal(readFileSync(theirs, "utf-8"), "theirs");
	});

	it("qwen: saves its own settings and QWEN.md as well", () => {
		const s = sandbox();
		qwen.install({ target: s.project, src: SRC });
		writeFileSync(join(s.project, ".qwen", "settings.json"), '{"mine":1}');
		writeFileSync(join(s.project, "QWEN.md"), "# mine\n");
		const r = qwen.update({ target: s.project, src: SRC, force: true });
		assert.deepEqual(r.saved, [".qwen/settings.json", "QWEN.md"]);
		assert.equal(
			readFileSync(join(r.backupDir, "qwen-settings.json"), "utf-8"),
			'{"mine":1}',
		);
		assert.equal(
			readFileSync(join(r.backupDir, "QWEN.md"), "utf-8"),
			"# mine\n",
		);
	});

	it("qwen: saves only what differs from what it writes", () => {
		const s = sandbox();
		qwen.install({ target: s.project, src: SRC });
		for (const dryRun of [true, false, false]) {
			const r = qwen.update({
				target: s.project,
				src: SRC,
				force: true,
				dryRun,
			});
			assert.deepEqual(r.saved, []);
			assert.equal(r.backupDir, null);
		}
		assert.deepEqual(hookBackups(s), []);
	});
});

describe("which harness a project is taken for", () => {
	const ids = (s) =>
		HARNESSES.filter((h) => h.detect(s.project)).map((h) => h.id);
	const place = (...harnesses) => {
		const s = sandbox();
		for (const h of harnesses) h.install({ target: s.project, src: SRC });
		return s;
	};

	it("only Qwen Code: plain doctor and update leave Claude Code out", () => {
		const s = place(qwen);
		assert.deepEqual(ids(s), ["qwen"]);
		const r = badi(s, "doctor");
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /0 failed/);
		assert.equal(badi(s, "update").status, 0);
		assert.equal(existsSync(join(s.project, "CLAUDE.md")), false);
		// Asked for by name, it is judged as before.
		assert.equal(doctor(s).status, 1);
	});

	it("Claude Code, and both", () => {
		assert.deepEqual(ids(place(claude)), ["claude"]);
		const s = place(claude, qwen);
		assert.deepEqual(ids(s), ["claude", "qwen"]);
		assert.equal(badi(s, "doctor").status, 0);
	});

	it(
		"a dangling .claude link is refused as a link, not as absent",
		LINKS,
		() => {
			const s = sandbox();
			symlinkSync(join(s.outside, "gone"), join(s.project, ".claude"));
			const r = badi(s, "update");
			assert.equal(r.status, 1);
			assert.match(r.out, /\.claude is a symbolic link/);
			assert.doesNotMatch(r.out, /No harness installation detected/);
			assert.deepEqual(readdirSync(s.outside), []);
		},
	);
});

describe("a guard entry that cannot stop a command", () => {
	const withFields = (fields) => ({
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: ["guard-bash", "branch-guard"].map((name) => ({
						...now(name, 30),
						...fields,
					})),
				},
			],
		},
	});
	for (const [fields, why] of [
		[{ async: true }, /"async" lets the command start/],
		[{ asyncRewake: true }, /"asyncRewake" lets the command start/],
		[{ if: "Bash(npm *)" }, /"if" field limits it/],
		[{ timeout: 0.001 }, /timeout is below 1 second/],
	]) {
		it(`${JSON.stringify(fields)}: doctor and update say where and why, the file stays`, () => {
			const text = JSON.stringify(withFields(fields));
			const s = installed(text);
			for (const run of [doctor, update]) {
				const r = run(s);
				assert.equal(r.status, 0, r.out);
				for (const [i, name] of ["guard-bash", "branch-guard"].entries()) {
					const line = r.out
						.split("\n")
						.find((l) => l.includes(`hooks.PreToolUse[0].hooks[${i}]`));
					assert.ok(line?.includes(`registers ${name}, but`), r.out);
					assert.match(line, why);
				}
				assert.match(r.out, /badi update does not change such an entry/);
				assert.doesNotMatch(r.out, /is healthy|no settings file .* registers/);
			}
			assert.equal(readFileSync(s.settings, "utf-8"), text);
		});
	}

	it("is not counted as registered; the same fields switched off are fine", () => {
		const none = { weak: [], unregistered: [] };
		assert.equal(findings(withFields({ async: true })).weak.length, 2);
		assert.deepEqual(findings(withFields({ async: false })), none);
		assert.deepEqual(findings(withFields({ timeout: 1 })), none);
	});

	it("is found after an old entry was migrated, which keeps the field", () => {
		const s = installed(
			JSON.stringify(bash({ ...sh("guard-bash"), async: true })),
		);
		const r = update(s);
		assert.match(r.out, /registers guard-bash, but .*"async"/);
		assert.match(r.out, /no settings file .* registers branch-guard/);
	});

	it("a long list is shortened", () => {
		const many = Array.from({ length: 40 }, () => ({
			...now("guard-bash"),
			async: true,
		}));
		const s = installed(JSON.stringify(bash(...many)));
		assert.match(update(s).out, /and 30 more like these/);
	});

	it("qwen: doctor and update report it as well", () => {
		const s = sandbox();
		qwen.install({ target: s.project, src: SRC });
		const file = join(s.project, ".qwen", "settings.json");
		const settings = JSON.parse(readFileSync(file, "utf-8"));
		settings.hooks.PreToolUse[0].hooks[0].async = true;
		writeFileSync(file, JSON.stringify(settings));
		for (const command of ["doctor", "update"]) {
			const r = badi(s, command, "--harness", "qwen");
			assert.match(
				r.out,
				/\.qwen\/settings\.json: .* registers guard-bash, but/,
			);
		}
	});
});

describe("old entries in settings.local.json", () => {
	it("update names them, leaves the file and ends incomplete", () => {
		for (const main of [undefined, '{"permissions":{}}']) {
			const s = installed(main);
			const local = join(s.project, ".claude", "settings.local.json");
			writeFileSync(local, LEGACY);
			for (const args of [["--dry-run"], ["--force", "--dry-run"], []]) {
				const r = update(s, ...args);
				assert.equal(r.status, 1, r.out);
				for (const h of surveyHooks(JSON.parse(LEGACY))) {
					assert.ok(
						r.out.includes(
							`.claude/settings.local.json: ${h.where} still runs an old .sh hook of badi (${h.name}); badi update does not rewrite that file`,
						),
						r.out,
					);
				}
				assert.match(
					r.out,
					/Update incomplete: \.claude\/settings\.local\.json: /,
				);
				assert.doesNotMatch(r.out, /Update complete!/);
			}
			assert.equal(readFileSync(local, "utf-8"), LEGACY);
		}
	});

	it("relative entries there are a warning only", () => {
		const s = installed();
		writeFileSync(
			join(s.project, ".claude", "settings.local.json"),
			JSON.stringify(bash(rel("guard-bash"))),
		);
		const r = update(s);
		assert.equal(r.status, 0, r.out);
		assert.match(
			r.out,
			/settings\.local\.json: hooks\.PreToolUse\[0\]\.hooks\[0\] runs a badi hook by a relative path/,
		);
	});
});

describe("badi update when hooks cannot run afterwards", () => {
	it("disableAllHooks: says so and does not announce session hooks", () => {
		const old = JSON.parse(LEGACY);
		const s = installed(JSON.stringify({ ...old, disableAllHooks: true }));
		const r = update(s);
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /SessionStart: matcher: new -> startup\|clear/);
		assert.match(r.out, /settings\.json sets disableAllHooks: no hook runs/);
		assert.doesNotMatch(r.out, /will run from now on/);
	});

	it("no guard registered: prints what doctor prints", () => {
		const s = installed('{"permissions":{}}');
		const lines = claude
			.doctor({ target: s.project, src: SRC })
			.checks.find((c) => /registered for the Bash/.test(c.label)).detail;
		const r = update(s);
		assert.equal(r.status, 0, r.out);
		for (const line of lines) assert.ok(r.out.includes(line), line);
	});

	it("a healthy project gets no such block", () => {
		for (const args of [[], ["--dry-run"], ["--force", "--dry-run"]]) {
			const r = update(installed(), ...args);
			assert.equal(r.status, 0, r.out);
			assert.doesNotMatch(r.out, /do not protect this project/);
		}
	});

	it("--force --dry-run and a missing settings.json are judged by what will be there", () => {
		const s = installed('{"hooks":{}}');
		const forced = update(s, "--force", "--dry-run");
		assert.doesNotMatch(forced.out, /do not protect this project/);
		rmSync(s.settings);
		const r = update(s, "--dry-run");
		assert.equal(r.status, 0, r.out);
		assert.doesNotMatch(r.out, /do not protect this project/);
		assert.equal(existsSync(s.settings), false);
	});
});

describe("badi doctor", () => {
	const check = (s, label) =>
		claude
			.doctor({ target: s.project })
			.checks.find((c) => c.label.includes(label));

	it("fails on every form of an old .sh hook and gives the fix", () => {
		for (const hook of [
			sh("guard-bash"),
			command('bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/guard-bash.sh'),
			{
				type: "command",
				command: "bash",
				args: [".claude/hooks/guard-bash.sh"],
			},
		]) {
			const s = installed(JSON.stringify(bash(hook)));
			const c = check(s, "not the old .sh ones");
			assert.equal(c.status, "fail");
			assert.match(c.detail[0], /hooks\.PreToolUse\[0\]\.hooks\[0\]/);
		}
		const s = installed(LEGACY);
		const r = doctor(s);
		assert.equal(r.status, 1);
		assert.ok(
			r.out.includes(
				"fix: badi update  (rewrites the old hook commands; a copy of settings.json is saved first)",
			),
			r.out,
		);
	});

	it("does not take a user's own .sh hook for one of badi's", () => {
		const s = installed(
			JSON.stringify(bash(command("bash .claude/hooks/my-guard-bash.sh"))),
		);
		assert.equal(check(s, "not the old .sh ones").status, "pass");
	});

	it("warns about relative commands, dead matchers and old timeouts, with the place", () => {
		const s = installed(TEMPLATES["v1.30.0"].text);
		for (const [label, line] of [
			["anchored", /relative path/],
			["SessionStart matchers", /"new", which never matches/],
			["timeouts are in seconds", /timeout of 5000/],
		]) {
			const c = check(s, label);
			assert.equal(c.status, "warn", label);
			assert.match(c.detail.join("\n"), line);
			assert.match(c.detail.join("\n"), /fix: badi update/);
		}
		assert.equal(doctor(s).status, 0);
	});

	it("never passes silently when no guard is registered", () => {
		for (const settings of [
			{},
			{ hooks: {} },
			bash(command("npm run lint")),
			{
				hooks: {
					PreToolUse: [
						{
							matcher: "Write",
							hooks: [now("guard-bash"), now("branch-guard")],
						},
					],
				},
			},
		]) {
			const s = installed(JSON.stringify(settings));
			const c = check(s, "registered for the Bash tool");
			assert.equal(c.status, "warn");
			assert.match(c.detail.join("\n"), /not running in this project unless/);
			assert.match(
				c.detail.join("\n"),
				/user level or through the badi plugin/,
			);
		}
		const s = installed();
		rmSync(s.settings);
		assert.equal(check(s, "registered for the Bash tool").status, "warn");
	});

	it("finds guards in settings.local.json and in other spellings", () => {
		const s = installed("{}");
		writeFileSync(
			join(s.project, ".claude", "settings.local.json"),
			JSON.stringify(
				bash(
					command('node "$CLAUDE_PROJECT_DIR"/.claude/hooks/guard-bash.mjs'),
					{
						type: "command",
						command: "node",
						// biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder of Claude Code
						args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/branch-guard.mjs"],
					},
				),
			),
		);
		assert.equal(check(s, "registered for the Bash tool").status, "pass");
	});

	it("reads matchers the way Claude Code does", () => {
		const covers = (matcher) =>
			findings({
				hooks: {
					PreToolUse: [
						{ matcher, hooks: [now("guard-bash"), now("branch-guard")] },
					],
				},
			}).unregistered.length === 0;
		for (const m of [
			undefined,
			"",
			"*",
			"Bash",
			"Edit | Bash",
			"Edit,Bash",
			"^Ba",
		]) {
			assert.equal(covers(m), true, String(m));
		}
		for (const m of ["bash", "BashOutput", "Edit", "(", "^Edit$", 5]) {
			assert.equal(covers(m), false, String(m));
		}
	});

	it("a duplicate key: names it, and does not say that update fixes the file", () => {
		const twice = `{\n"env":{},\n"e\\u006ev":{},${LEGACY.trim().slice(1)}`;
		const s = installed(twice);
		const r = doctor(s);
		assert.equal(r.status, 1);
		assert.match(
			r.out,
			/fix: edit \.claude\/settings\.json by hand: it holds the same key twice in one object \("env", the second time in line 3\)/,
		);
		assert.doesNotMatch(r.out, /fix: badi update|badi update {5}/);
		assert.match(r.out, /Edit by hand what the fix lines above name/);
		assert.match(update(s).out, /same key twice .*"env"/);

		// The key is text of the project.
		const nasty = `{"\\u001b]0;x":1,"\\u001b]0;x":2,${LEGACY.trim().slice(1)}`;
		writeFileSync(s.settings, nasty);
		for (const run of [doctor, update]) {
			assert.ok(!run(s).out.includes("\u001b"));
		}
	});

	it("a dead matcher in front of a user's hook: by hand, and update warns", () => {
		const settings = structuredClone(SHIPPED);
		settings.hooks.SessionStart[0].matcher = "new";
		settings.hooks.SessionStart[0].hooks.push(command("echo mine"));
		const s = installed(JSON.stringify(settings));
		const advice = () => check(s, "SessionStart matchers").detail.join("\n");
		assert.match(
			advice(),
			/fix: change the matcher by hand at \.claude\/settings\.json: hooks\.SessionStart\[0\]:/,
		);
		assert.doesNotMatch(advice(), /fix: badi update/);
		const r = update(s);
		assert.equal(r.status, 0, r.out);
		assert.match(
			r.out,
			/hooks\.SessionStart\[0\] has the matcher "new", which never matches; it was left/,
		);
		// Both kinds at once get both lines.
		settings.hooks.SessionStart[1].matcher = "resumed";
		writeFileSync(s.settings, JSON.stringify(settings));
		assert.match(advice(), /fix: badi update/);
		assert.match(advice(), /by hand at [^,]*SessionStart\[0\]:/);
	});

	it("the project's own absolute path is registered and anchored", () => {
		const s = installed();
		const dir = join(s.project, ".claude", "hooks");
		const at = (root, name) => `"${join(root, `${name}.mjs`)}"`;
		const guards = (root) =>
			JSON.stringify(
				bash(command(`node ${at(root, "guard-bash")}`), {
					type: "command",
					command: "node",
					args: [join(root, "branch-guard.mjs")],
				}),
			);
		writeFileSync(s.settings, guards(dir));
		assert.equal(check(s, "anchored").status, "pass");
		assert.equal(check(s, "registered for the Bash tool").status, "pass");
		assert.doesNotMatch(update(s).out, /do not protect|relative path/);

		// Another project's scripts are anchored, but not this project's guards.
		writeFileSync(s.settings, guards(join(s.outside, ".claude", "hooks")));
		assert.equal(check(s, "anchored").status, "pass");
		assert.equal(check(s, "registered for the Bash tool").status, "warn");
	});

	it("tells an absolute path from a relative one", () => {
		const unanchored = (cmd) => isUnanchored(command(cmd));
		for (const path of [
			"/a/.claude/hooks/x.mjs",
			'"/a b/.claude/hooks/x.mjs"',
			"'/a b/.claude/hooks/x.mjs'",
			"/a\\ b/.claude/hooks/x.mjs",
			'"C:\\a\\.claude\\hooks\\x.mjs"',
			"~/.claude/hooks/x.mjs",
			'"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.mjs',
		]) {
			assert.equal(unanchored(`node ${path}`), false, path);
		}
		for (const path of [
			".claude/hooks/x.mjs",
			"./.claude/hooks/x.mjs",
			"a/.claude/hooks/x.mjs",
			'"../a b/.claude/hooks/x.mjs"',
			"/a/run.mjs .claude/hooks/x.mjs",
		]) {
			assert.equal(unanchored(`node ${path}`), true, path);
		}
	});

	it("a single-quoted variable is no registration: the shell keeps it", () => {
		const hook = (name) =>
			command(`node '$CLAUDE_PROJECT_DIR/.claude/hooks/${name}.mjs'`);
		assert.equal(
			findings(bash(hook("guard-bash"), hook("branch-guard"))).unregistered
				.length,
			2,
		);
	});

	it("warns about every timeout of 1000 or more; update keeps the unknown ones", () => {
		const settings = structuredClone(SHIPPED);
		const [guard, branch] = settings.hooks.PreToolUse[0].hooks;
		guard.timeout = 8000;
		branch.timeout = 1000;
		settings.hooks.PreToolUse[0].hooks.push(command("echo mine", 60000));
		const text = JSON.stringify(settings);
		const s = installed(text);
		const lines = () => check(s, "timeouts are in seconds").detail;
		assert.equal(lines().length, 3);
		assert.match(lines()[0], /\(guard-bash\) has a timeout of 8000/);
		assert.match(lines()[1], /\(branch-guard\) has a timeout of 1000/);
		assert.match(
			lines()[2],
			/fix: change the timeout by hand.*guard-bash with 30/,
		);
		assert.equal(update(s).status, 0);
		assert.equal(readFileSync(s.settings, "utf-8"), text);

		guard.timeout = 5000;
		branch.timeout = 999;
		writeFileSync(s.settings, JSON.stringify(settings));
		assert.deepEqual(lines().length, 2);
		assert.match(lines()[1], /fix: badi update/);
	});

	it("does not list what a linked skills-vault points to", LINKS, () => {
		const s = installed();
		const vault = join(s.project, ".claude", "skills-vault");
		rmSync(vault, { recursive: true });
		symlinkSync(s.outside, vault);
		const c = check(s, "Skill vault exists");
		assert.equal(c.status, "warn");
		assert.match(c.detail[0], /skills-vault is a symbolic link/);
	});

	it("warns when hooks are switched off", () => {
		const s = installed(JSON.stringify({ ...SHIPPED, disableAllHooks: true }));
		assert.equal(check(s, "disableAllHooks").status, "warn");
	});
});

describe("qwen", () => {
	const LABEL = /registered for the shell tool/;

	it("doctor warns about a settings file without the guards and prints the block", () => {
		const s = sandbox();
		const file = join(s.project, ".qwen", "settings.json");
		mkdirSync(dirname(file));
		const mine = '{"permissions":{},"$version":3}';
		writeFileSync(file, mine);
		qwen.update({ target: s.project, src: SRC });
		assert.equal(readFileSync(file, "utf-8"), mine, "no automatic merge");

		const find = () =>
			qwen
				.doctor({ target: s.project })
				.checks.find((c) => LABEL.test(c.label));
		const c = find();
		assert.equal(c.status, "warn");
		const block = JSON.parse(c.detail.slice(c.detail.indexOf("{")).join("\n"));
		assert.equal(block.matcher, "run_shell_command");
		writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [block] } }));
		assert.equal(find().status, "pass");
	});

	it("passes on a fresh install", () => {
		const s = sandbox();
		qwen.install({ target: s.project, src: SRC });
		const { checks } = qwen.doctor({ target: s.project });
		assert.equal(checks.find((c) => LABEL.test(c.label)).status, "pass");
	});

	it("writes timeouts in milliseconds, which every Qwen Code version reads alike", () => {
		const { hooks } = translateSettings(SHIPPED);
		const all = surveyHooks({ hooks }).map((h) => h.hook.timeout);
		assert.ok(all.length > 10);
		assert.ok(all.every((t) => t >= 15000));
		const old = translateSettings(bash(now("guard-bash", 5000))).hooks;
		assert.equal(old.PreToolUse[0].hooks[0].timeout, 5000);
	});
});

describe("harness adapters do not write through links", LINKS, () => {
	const cases = [
		[claude, "CLAUDE.md"],
		[cursor, ".cursor/rules/badi-main.mdc"],
		[cursor, ".cursor/mcp.json"],
		[gemini, "GEMINI.md"],
		[gemini, ".gemini/settings.json"],
		[windsurf, ".windsurfrules"],
		[agents, "AGENTS.md"],
		[qwen, "QWEN.md"],
		[qwen, ".qwen/settings.json"],
	];
	const quietly = (fn) => {
		const log = console.log;
		console.log = () => {};
		try {
			return fn();
		} finally {
			console.log = log;
		}
	};
	const RUNS = [
		["install", false],
		["install", true],
		["update", false],
		["update", true],
	];

	for (const [harness, file] of cases) {
		it(`${harness.id}: a link at ${file} is left alone`, () => {
			for (const [method, force] of RUNS) {
				for (const dangling of [true, false]) {
					const s = sandbox();
					const link = join(s.project, ...file.split("/"));
					const theirs = join(s.outside, "theirs");
					if (!dangling) writeFileSync(theirs, "theirs");
					mkdirSync(dirname(link), { recursive: true });
					symlinkSync(theirs, link);
					const before = snapshot(s.outside);
					quietly(() =>
						harness[method]({ target: s.project, src: SRC, force }),
					);
					assert.deepEqual(snapshot(s.outside), before);
					assert.ok(lstatSync(link).isSymbolicLink());
				}
			}
		});
	}

	for (const [harness, dir] of [
		[cursor, ".cursor"],
		[cursor, ".cursor/commands"],
		[gemini, ".gemini"],
		[qwen, ".qwen"],
		[qwen, ".qwen/agents"],
		[qwen, ".qwen/commands"],
	]) {
		it(`${harness.id}: a linked ${dir} stops it before anything is written`, () => {
			for (const [method, force] of RUNS) {
				const s = sandbox();
				const link = join(s.project, ...dir.split("/"));
				mkdirSync(dirname(link), { recursive: true });
				symlinkSync(s.outside, link);
				const before = snapshot(s.project);
				assert.throws(
					() => harness[method]({ target: s.project, src: SRC, force }),
					{ code: "LINK" },
				);
				assert.deepEqual(readdirSync(s.outside), []);
				assert.deepEqual(snapshot(s.project), before);
			}
		});
	}

	it("claude: no seed file is written through a linked workspace or a link at its name", () => {
		for (const [method, force] of RUNS) {
			const s = sandbox();
			const dot = join(s.project, ".claude");
			mkdirSync(dot);
			symlinkSync(s.outside, join(dot, "workspace"));
			symlinkSync(join(s.outside, "gone.md"), join(dot, "memory.md"));
			quietly(() => claude[method]({ target: s.project, src: SRC, force }));
			assert.deepEqual(readdirSync(s.outside), []);
			// The rest of the install is there, security fixes included.
			assert.ok(existsSync(join(dot, "hooks", "guard-bash.mjs")));
			assert.ok(existsSync(join(dot, "knowledge-base.md")));
		}
	});
});

// The table in lib/harnesses/_claude-code.js: which files tell Claude Code from
// the other harnesses.
describe("Claude Code beside the files of another harness", () => {
	const ids = (s) =>
		HARNESSES.filter((h) => h.detect(s.project)).map((h) => h.id);
	const put = (s, rel, text) => {
		const path = join(s.project, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	};
	const OLD_SETS = Object.entries(TEMPLATES).filter(([v]) => v !== "v1.37.0");

	for (const [version, { text }] of Object.entries(TEMPLATES)) {
		it(`a Claude Code project of ${version} alone, and with CLAUDE.md beside Qwen Code`, () => {
			const s = sandbox();
			put(s, ".claude/settings.json", text);
			assert.deepEqual(ids(s), ["claude"]);
			put(s, "CLAUDE.md", "# mine\n");
			assert.deepEqual(ids(s), ["claude"]);
			put(s, "QWEN.md", "# mine\n");
			assert.deepEqual(ids(s), ["claude", "qwen"]);
		});
	}

	// The two states a Qwen-only project of 1.37.0 to 1.38.1 can be in: from the
	// npm package, and from a source checkout, which carried more files along.
	for (const [what, more] of [
		["the npm package", []],
		["a source checkout", ["knowledge-base.md", "memory.md"]],
	]) {
		it(`Qwen only, set up with ${what} of 1.38.1: stays that, and update adds no CLAUDE.md`, () => {
			const s = sandbox();
			qwen.install({ target: s.project, src: SRC });
			writeFileSync(s.settings, TEMPLATES["v1.37.0"].text);
			for (const name of more) put(s, `.claude/${name}`, "# notes\n");
			assert.deepEqual(ids(s), ["qwen"]);
			for (const command of ["doctor", "update", "doctor"]) {
				const r = badi(s, command);
				assert.equal(r.status, 0, r.out);
				// The same files could be what is left of a Claude Code project.
				assert.match(r.out, /Claude Code was left out: nothing shows/);
				assert.match(r.out, /badi update --harness claude/);
				assert.doesNotMatch(r.out, /is healthy/);
			}
			assert.equal(existsSync(join(s.project, "CLAUDE.md")), false);
			assert.deepEqual(ids(s), ["qwen"]);
		});
	}

	it("Qwen only, set up with this badi: healthy, and no such line", () => {
		const s = sandbox();
		qwen.install({ target: s.project, src: SRC });
		const r = badi(s, "doctor");
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /is healthy/);
		assert.doesNotMatch(r.out + badi(s, "update").out, /was left out/);
	});

	for (const [version, { text }] of OLD_SETS) {
		for (const other of ["QWEN.md", ".qwen/notes.md"]) {
			it(`settings.json of ${version} beside ${other}, without CLAUDE.md: Claude Code as well`, () => {
				const s = sandbox();
				put(s, ".claude/settings.json", text);
				put(s, other, "# mine\n");
				assert.deepEqual(ids(s), ["claude", "qwen"]);
			});
		}
	}

	it("such a project: doctor is not healthy, update migrates the old hooks", () => {
		const s = sandbox();
		put(s, ".claude/settings.json", LEGACY);
		put(s, ".claude/hooks/guard-bash.sh", "exit 0\n");
		put(s, "QWEN.md", "# mine\n");
		const before = badi(s, "doctor");
		assert.equal(before.status, 1, before.out);
		assert.match(before.out, /runs the old guard-bash\.sh/);
		assert.equal(badi(s, "update").status, 0);
		assert.equal(
			readFileSync(s.settings, "utf-8"),
			rewriteSettingsText(LEGACY).text,
		);
		// The old values were the proof; afterwards CLAUDE.md is.
		assert.deepEqual(ids(s), ["claude", "qwen"]);
	});

	it("CLAUDE.md kept in .claude/, and settings.local.json, count", () => {
		for (const rel of [".claude/CLAUDE.md", ".claude/settings.local.json"]) {
			const s = sandbox();
			qwen.install({ target: s.project, src: SRC });
			put(s, rel, "{}");
			assert.deepEqual(ids(s), ["claude", "qwen"], rel);
		}
	});

	it("settings that show nothing for certain are named, not passed over", () => {
		for (const [text, line] of [
			["{ nope", /settings\.json is not valid JSON/],
			['{"permissions":{}}', /holds settings that badi did not write/],
			[
				JSON.stringify(bash(command("npm run lint"))),
				/holds settings that badi did not write/,
			],
		]) {
			const s = sandbox();
			qwen.install({ target: s.project, src: SRC });
			writeFileSync(s.settings, text);
			assert.deepEqual(ids(s), ["qwen"]);
			for (const command of ["doctor", "update"]) {
				const r = badi(s, command);
				assert.match(r.out, line);
				assert.doesNotMatch(r.out, /is healthy/);
			}
			// Asked for one harness, badi does not talk about another.
			const named = badi(s, "doctor", "--harness", "qwen");
			assert.doesNotMatch(named.out, /was left out/);
		}
	});

	for (const h of [cursor, gemini, windsurf, agents]) {
		it(`${h.id} only, with a watcher: doctor passes, update adds nothing for Claude Code`, () => {
			const s = sandbox();
			h.install({ target: s.project, src: SRC });
			const made = badi(s, "agent", "create", "my-watch");
			assert.equal(made.status, 0, made.out);
			assert.ok(existsSync(join(s.project, ".claude", "watchers")));
			assert.deepEqual(ids(s), [h.id]);
			const before = snapshot(s.project);
			for (const command of ["doctor", "update"]) {
				const r = badi(s, command);
				assert.equal(r.status, 0, r.out);
				assert.doesNotMatch(r.out, /was left out/);
			}
			assert.match(badi(s, "doctor").out, /is healthy/);
			assert.deepEqual(snapshot(s.project), before);
		});

		it(`${h.id} beside a Claude Code settings.json: both`, () => {
			const s = sandbox();
			h.install({ target: s.project, src: SRC });
			put(s, ".claude/settings.json", SHIPPED_TEXT);
			assert.deepEqual(ids(s).sort(), ["claude", h.id].sort());
		});
	}
});

describe("a key that is there twice in a current settings file", () => {
	const doubled = (extra) =>
		SHIPPED_TEXT.trimEnd().replace(/\}$/, `,\n${extra}}\n`);

	it("update and doctor name the key and its line, and write nothing", () => {
		const text = doubled('"env": {},\n"env": {"A":"1"}');
		const s = installed(text);
		const line = text.split("\n").findLastIndex((l) => l.includes("env")) + 1;
		for (const run of [update, doctor]) {
			const r = run(s);
			assert.equal(r.status, 0, r.out);
			assert.ok(
				r.out.includes(
					`.claude/settings.json holds the same key twice in one object ("env", the second time in line ${line}): only the last one counts`,
				),
				r.out,
			);
			assert.doesNotMatch(r.out, /is healthy|do not run: a key/);
		}
		assert.equal(readFileSync(s.settings, "utf-8"), text);
	});

	for (const [what, text] of [
		["hooks", doubled('"hooks": {}')],
		["PreToolUse", SHIPPED_TEXT.replace(/\}\s*\}\s*$/, ', "PreToolUse": []}}')],
	]) {
		it(`a second, empty "${what}" hides the guards: the advice is to merge, not to add`, () => {
			const s = installed(text);
			for (const run of [update, doctor]) {
				const r = run(s);
				assert.match(
					r.out,
					new RegExp(
						`guard-bash and branch-guard do not run: a key is there twice.*settings\\.json: "${what}" in line \\d+`,
					),
				);
				assert.match(r.out, /fix: merge the two by hand/);
				assert.doesNotMatch(r.out, /to register it, add/);
			}
		});
	}

	it("settings.local.json and .qwen/settings.json are looked at too", () => {
		const s = installed();
		writeFileSync(
			join(s.project, ".claude", "settings.local.json"),
			'{"env":{},"env":{}}',
		);
		qwen.install({ target: s.project, src: SRC });
		const file = join(s.project, ".qwen", "settings.json");
		const own = readFileSync(file, "utf-8");
		writeFileSync(file, own.trimEnd().replace(/\}$/, ',"hooks":{}}'));
		for (const command of ["update", "doctor"]) {
			const r = badi(s, command);
			assert.equal(r.status, 0, r.out);
			assert.match(r.out, /settings\.local\.json holds the same key twice/);
			assert.match(r.out, /\.qwen\/settings\.json holds the same key twice/);
			assert.match(r.out, /do not run: a key is there twice/);
			assert.doesNotMatch(r.out, /add this under hooks\.PreToolUse/);
		}
	});

	it("many of them are shortened, and a key prints without control characters", () => {
		const many = Array.from({ length: 30 }, () => '"\\u001b]0;x":1').join();
		const s = installed(doubled(many));
		const r = update(s);
		assert.match(r.out, /and 24 more keys like this/);
		assert.ok(!r.out.includes("\u001b"));
	});

	it("in an old file update gives the cause once and no line per entry", () => {
		const text = `{"env":{},"env":{},${LEGACY.trim().slice(1)}`;
		const s = installed(text);
		const r = update(s);
		assert.equal(r.status, 1, r.out);
		assert.equal(r.out.match(/same key twice/g).length, 1);
		assert.match(
			r.out,
			/same key twice .*: fix this, then run badi update again/,
		);
		assert.doesNotMatch(r.out, /edit it by hand|by hand: |change it to/);
		assert.match(r.out, /settings\.json: not brought up to date/);
		// The file registers them in the old form, which the next update converts:
		// adding them by hand would give each guard twice.
		assert.doesNotMatch(r.out, /to register it, add|no settings file of this/);
		assert.equal(readFileSync(s.settings, "utf-8"), text);

		// The way the message gives leads to every guard once.
		writeFileSync(s.settings, LEGACY);
		const fixed = update(s);
		assert.equal(fixed.status, 0, fixed.out);
		assert.doesNotMatch(fixed.out, /a second time|to register it, add/);
	});
});

describe("doctor on a settings.json it cannot read", () => {
	const cases = {
		"invalid JSON": ["{ nope", /fix: correct it by hand/],
		"more than 1 MiB": [
			`${SHIPPED_TEXT}${" ".repeat(1024 * 1024)}`,
			/fix: make it smaller by hand/,
		],
		"a link": [null, /fix: put a regular file there/],
	};
	for (const [what, [text, fix]] of Object.entries(cases)) {
		it(`${what}: by hand, no badi update, and nothing claimed about the guards`, {
			skip: text === null && LINKS.skip,
		}, () => {
			const s = installed(text ?? undefined);
			if (text === null) {
				const theirs = join(s.outside, "theirs.json");
				writeFileSync(theirs, SHIPPED_TEXT);
				rmSync(s.settings);
				symlinkSync(theirs, s.settings);
			}
			const r = doctor(s);
			assert.equal(r.status, 1, r.out);
			assert.match(r.out, fix);
			assert.match(r.out, /Edit by hand what the fix lines above name/);
			assert.doesNotMatch(r.out, /badi init --force|badi update {5}/);
			assert.match(
				r.out,
				/not known whether guard-bash and branch-guard are registered/,
			);
			assert.doesNotMatch(r.out, /no settings file .* registers/);
			assert.doesNotMatch(
				r.out,
				/OK {2}(hooks are not switched off|hook timeouts|SessionStart)/,
			);
		});
	}

	it("with another problem that update solves, both steps are given", () => {
		const s = installed("{ nope");
		rmSync(join(s.project, ".claude", "hooks", "guard-bash.mjs"));
		const r = doctor(s);
		assert.match(r.out, /Edit by hand what the fix lines above name/);
		assert.match(r.out, /Then run: badi update, for the other problems/);
	});
});

describe("qwen: hooks that are switched off or not anchored", () => {
	/** Change .qwen/settings.json of a fresh install. */
	function changed(change) {
		const s = sandbox();
		qwen.install({ target: s.project, src: SRC });
		const file = join(s.project, ".qwen", "settings.json");
		const settings = JSON.parse(readFileSync(file, "utf-8"));
		change(settings, settings.hooks.PreToolUse[0].hooks, s);
		writeFileSync(file, JSON.stringify(settings));
		return s;
	}
	const both = (s) => [badi(s, "update"), badi(s, "doctor")];

	it("disableAllHooks", () => {
		const s = changed((settings) => {
			settings.disableAllHooks = true;
		});
		for (const r of both(s)) {
			assert.equal(r.status, 0, r.out);
			assert.match(
				r.out,
				/\.qwen\/settings\.json sets disableAllHooks: no hook runs/,
			);
			assert.doesNotMatch(r.out, /is healthy/);
		}
	});

	const KEY = "v1:PreToolUse:run_shell_command:0ae4d415c175df71";
	for (const [what, change, message] of [
		[
			'"enabled": false',
			(_s, guards) => {
				guards[0].enabled = false;
			},
			/registers guard-bash, but .*"enabled": false switches it off/,
		],
		[
			"a name in hooks.disabled",
			(settings, guards) => {
				guards[0].name = "g";
				settings.hooks.disabled = ["g"];
			},
			/registers guard-bash, but .*hooks\.disabled names it/,
		],
		[
			"a key in hooks.disabled",
			(settings) => {
				settings.hooks.disabled = [KEY];
			},
			/registers guard-bash, but .*which may be this entry/,
		],
	]) {
		it(what, () => {
			for (const r of both(changed(change))) {
				assert.equal(r.status, 0, r.out);
				assert.match(r.out, message);
			}
		});
	}

	it("a hooks.disabled list about other hooks is no finding", () => {
		const s = changed((settings) => {
			settings.hooks.disabled = ["x", 5, KEY.replace("Pre", "Post")];
		});
		for (const r of both(s)) {
			assert.doesNotMatch(r.out, /do(es)? not protect/);
		}
		assert.match(badi(s, "doctor").out, /is healthy/);
	});

	it("without the settings file nothing is switched off or doubled", () => {
		const s = sandbox();
		const { checks } = qwen.doctor({ target: s.project, src: SRC });
		for (const label of [/disableAllHooks/, /no key appears twice/]) {
			assert.equal(checks.find((c) => label.test(c.label)).status, "pass");
		}
	});

	it("the project's own absolute path is anchored; a relative one is named", () => {
		const s = changed((_settings, guards, { project }) => {
			for (const hook of guards) {
				hook.command = hook.command.replace("$QWEN_PROJECT_DIR", project);
			}
		});
		assert.match(badi(s, "doctor").out, /is healthy/);
		const relative = changed((_settings, guards) => {
			guards[1].command = "node .claude/hooks/branch-guard.mjs";
		});
		const r = badi(relative, "doctor");
		assert.match(
			r.out,
			/hooks\.PreToolUse\[0\]\.hooks\[1\] uses a relative path/,
		);
		assert.match(r.out, /fix: start the path with "\$QWEN_PROJECT_DIR\/"/);
	});
});

describe("commands and agents that differ from the shipped ones", () => {
	const OLD_PROMPT = "---\nname: old\n---\n";
	const EDITS = {
		claude: [
			".claude/commands/hotfix.md",
			".claude/commands-vault/hotfix.md",
			".claude/commands-vault/ship.md",
			".claude/agents/coach.md",
		],
		qwen: [
			".qwen/commands/hotfix.md",
			".qwen/commands/badi-clear.md",
			".qwen/agents/coach.md",
		],
		cursor: [".cursor/commands/hotfix.md", ".cursor/commands/ship.md"],
	};
	for (const h of [claude, qwen, cursor]) {
		it(`${h.id}: update counts them, keeps them and names the command; doctor has one line`, () => {
			const s = sandbox();
			h.install({ target: s.project, src: SRC });
			const fresh = badi(s, "update");
			assert.doesNotMatch(fresh.out, /Not updated:/);
			for (const rel of EDITS[h.id]) {
				writeFileSync(join(s.project, ...rel.split("/")), OLD_PROMPT);
			}
			const counted =
				h === cursor ? "2 slash commands" : "2 slash commands and 1 agent";
			for (const args of [["--dry-run"], []]) {
				const r = badi(s, "update", ...args);
				assert.equal(r.status, 0, r.out);
				assert.ok(
					r.out.includes(`${h.name}: ${counted} in this project differ`),
					r.out,
				);
				assert.ok(r.out.includes(`badi update --force --harness ${h.id}`));
				assert.match(r.out, /your own edits included/);
				assert.ok(r.out.includes(`${h.name}, without a copy: .`), r.out);
				assert.ok(
					r.out.indexOf("Not updated:") < r.out.indexOf("Update complete!"),
				);
			}
			const d = badi(s, "doctor");
			assert.equal(d.status, 0, d.out);
			assert.equal(d.out.split(`${counted} in this project`).length, 2);
			assert.match(d.out, /is healthy/);
			for (const rel of EDITS[h.id]) {
				const path = join(s.project, ...rel.split("/"));
				assert.equal(readFileSync(path, "utf-8"), OLD_PROMPT, rel);
			}
			// What the text says about --force: replaced, and no copy of it kept.
			const forced = badi(s, "update", "--force");
			assert.equal(forced.status, 0, forced.out);
			assert.doesNotMatch(forced.out, /Not updated:/);
			assert.doesNotMatch(badi(s, "doctor").out, /in this project differ/);
			const kept = Object.entries(snapshot(s.project)).filter(
				([, body]) => body === Buffer.from(OLD_PROMPT).toString("base64"),
			);
			assert.deepEqual(kept, []);
		});
	}

	it("line endings and missing files are no difference", () => {
		const s = installed();
		const file = join(s.project, ".claude", "commands", "hotfix.md");
		const text = readFileSync(file, "utf-8");
		writeFileSync(file, text.replaceAll("\n", "\r\n"));
		rmSync(join(s.project, ".claude", "agents", "coach.md"));
		const { outdatedPrompts } = claude.doctor({ target: s.project, src: SRC });
		assert.deepEqual(outdatedPrompts, { commands: 0, agents: 0 });
	});
});

describe("lines a user has to understand", () => {
	it("a fresh cursor or gemini project has no unexplained warning", () => {
		for (const [h, rel] of [
			[cursor, ".cursor/mcp.json"],
			[gemini, ".gemini/settings.json"],
		]) {
			const s = sandbox();
			h.install({ target: s.project, src: SRC });
			// The npm package holds no .mcp.json, so its installs lack this file.
			const file = join(s.project, ...rel.split("/"));
			rmSync(file, { force: true });
			const r = badi(s, "doctor");
			assert.equal(r.status, 0, r.out);
			assert.match(r.out, /not there, and not needed/);
			assert.match(r.out, /is healthy/);
			writeFileSync(file, "{ nope");
			assert.equal(badi(s, "doctor").status, 1);
		}
	});

	it("doctor does not say that the hooks require bash", () => {
		assert.doesNotMatch(doctor(installed()).out, /hooks require bash/);
	});
});
