import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseMenuAnswer } from "../lib/commands/init.js";
import claudeAdapter, {
	findRelativeHookCommands,
	hookFilesFromSettings,
} from "../lib/harnesses/claude.js";
import cursorAdapter, { transformCommand } from "../lib/harnesses/cursor.js";
import geminiAdapter from "../lib/harnesses/gemini.js";
import {
	detectHarness,
	getHarness,
	HARNESS_IDS,
	HARNESSES,
	resolveHarnesses,
} from "../lib/harnesses/index.js";
import {
	fetchJsonWithTimeout,
	fetchWithTimeout,
	refusedAddressReason,
	validateUrl,
} from "../lib/helpers.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");
const PKG_ROOT = resolve(__dirname, "..");
const SRC = resolve(PKG_ROOT, ".claude");

const boxes = [];
after(() => {
	for (const box of boxes) rmSync(box, { recursive: true, force: true });
});
function mkTmp() {
	const box = mkdtempSync(join(tmpdir(), "badi-harness-"));
	boxes.push(box);
	return box;
}

// Home, config and state of a child process stay in the test's own directory,
// and its PATH names a directory that does not exist: no scheduler and no
// package manager is in reach.
function childEnv(dir, extraEnv = {}) {
	return {
		...process.env,
		HOME: dir,
		USERPROFILE: dir,
		XDG_CONFIG_HOME: join(dir, ".xdg"),
		BADI_STATE_HOME: join(dir, ".badi-state"),
		BADI_PREFS_HOME: dir,
		BADI_NO_UPDATE_NOTIFIER: "1",
		BADI_TELEMETRY: "off",
		PATH: join(dir, "no-such-bin"),
		...extraEnv,
	};
}

function runCli(args, cwd, extraEnv = {}) {
	return execFileSync(process.execPath, [CLI, ...args], {
		encoding: "utf-8",
		timeout: 20000,
		cwd,
		env: childEnv(cwd, extraEnv),
	});
}

describe("harness registry", () => {
	it("6 harnesses registered: claude, cursor, gemini, windsurf, agents, qwen", () => {
		// Copy before sorting: HARNESS_IDS is a module-level export and
		// Array#sort mutates in place, which used to leak into later tests.
		assert.deepEqual([...HARNESS_IDS].sort(), [
			"agents",
			"claude",
			"cursor",
			"gemini",
			"qwen",
			"windsurf",
		]);
	});

	it("claude stays first (detectHarness/doctor default depend on order)", () => {
		assert.equal(HARNESSES[0].id, "claude");
	});

	it("getHarness finds by id", () => {
		assert.equal(getHarness("claude").id, "claude");
		assert.equal(getHarness("cursor").id, "cursor");
		assert.equal(getHarness("gemini").id, "gemini");
		assert.equal(getHarness("yok"), null);
	});

	it("resolveHarnesses 'all' returns all harnesses", () => {
		const r = resolveHarnesses("all");
		assert.equal(r.length, 6);
	});

	it("resolveHarnesses parses comma-separated values", () => {
		const r = resolveHarnesses("claude,cursor");
		assert.equal(r.length, 2);
		assert.equal(r[0].id, "claude");
		assert.equal(r[1].id, "cursor");
	});

	it("resolveHarnesses returns a single id", () => {
		const r = resolveHarnesses("gemini");
		assert.equal(r.length, 1);
		assert.equal(r[0].id, "gemini");
	});

	it("resolveHarnesses returns an empty array for an empty string", () => {
		assert.deepEqual(resolveHarnesses(""), []);
		assert.deepEqual(resolveHarnesses(null), []);
	});

	it("resolveHarnesses throws on an unknown id", () => {
		assert.throws(() => resolveHarnesses("bogus"), /Unknown harness/);
	});

	it("resolveHarnesses works case-insensitively", () => {
		assert.equal(resolveHarnesses("CURSOR")[0].id, "cursor");
		assert.equal(resolveHarnesses("Gemini")[0].id, "gemini");
		assert.equal(resolveHarnesses("ALL").length, 6);
		const mixed = resolveHarnesses("Claude,CURSOR");
		assert.equal(mixed[0].id, "claude");
		assert.equal(mixed[1].id, "cursor");
	});

	it("detectHarness returns null in an empty directory", () => {
		const tmp = mkTmp();
		try {
			assert.equal(detectHarness(tmp), null);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("detectHarness returns claude for .claude", () => {
		const tmp = mkTmp();
		try {
			mkdirSync(join(tmp, ".claude"));
			assert.equal(detectHarness(tmp)?.id, "claude");
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("every adapter carries the required fields", () => {
		for (const h of HARNESSES) {
			assert.ok(h.id);
			assert.ok(h.name);
			assert.ok(typeof h.install === "function");
			assert.ok(typeof h.update === "function");
			assert.ok(typeof h.doctor === "function");
			assert.ok(typeof h.detect === "function");
			assert.ok(h.supports && typeof h.supports === "object");
		}
	});
});

describe("claude adapter", () => {
	let tmp;
	before(() => {
		tmp = mkTmp();
	});
	after(() => rmSync(tmp, { recursive: true, force: true }));

	it("install generates .claude/ in an empty directory", () => {
		const r = claudeAdapter.install({ target: tmp, src: SRC });
		assert.ok(r.copied > 0);
		assert.ok(existsSync(join(tmp, ".claude")));
	});

	it("install copies CLAUDE.md", () => {
		assert.ok(existsSync(join(tmp, "CLAUDE.md")));
	});

	it("install places the Node.js hooks", () => {
		const hook = join(tmp, ".claude", "hooks", "guard-bash.mjs");
		assert.ok(existsSync(hook), "guard-bash.mjs should exist");
	});

	it("detect detects an installed directory", () => {
		assert.equal(claudeAdapter.detect(tmp), true);
	});

	it("doctor reports fail=0 after install", () => {
		const r = claudeAdapter.doctor({ target: tmp });
		assert.equal(r.fail, 0);
		assert.ok(Array.isArray(r.checks));
		assert.equal(r.pass + r.warn + r.fail, r.checks.length);
	});

	it("update --force preserves user files", () => {
		const memPath = join(tmp, ".claude", "memory.md");
		writeFileSync(memPath, "# Ozel icerik - kayip olmasin");
		claudeAdapter.update({ target: tmp, src: SRC, force: true });
		assert.ok(readFileSync(memPath, "utf-8").includes("Ozel icerik"));
	});

	it("safe update preserves existing non-hook files but keeps hook scripts current", () => {
		// Hook scripts are badi's code, not user content: a project that kept
		// its old copies would never receive a fix made in the package.
		const settings = join(tmp, ".claude", "settings.json");
		const agent = join(tmp, ".claude", "agents", "auditor.md");
		const hook = join(tmp, ".claude", "hooks", "guard-bash.mjs");
		const mySettings = '{"permissions":{"allow":["Bash(ls:*)"]},"hooks":{}}\n';
		writeFileSync(settings, mySettings);
		writeFileSync(agent, "---\nname: auditor\n---\nmy own edit\n");
		writeFileSync(hook, "// a hook script from an older badi\n");

		const r = claudeAdapter.update({ target: tmp, src: SRC });

		assert.equal(readFileSync(settings, "utf-8"), mySettings);
		assert.ok(readFileSync(agent, "utf-8").includes("my own edit"));
		assert.deepEqual(
			readFileSync(hook),
			readFileSync(join(SRC, "hooks", "guard-bash.mjs")),
		);
		assert.deepEqual(r.hooks.refreshed, [
			{ file: "hooks/guard-bash.mjs", was: "differs" },
		]);
	});

	it("doctor fails on a hook script that differs from the package", () => {
		const hook = join(tmp, ".claude", "hooks", "guard-bash.mjs");
		writeFileSync(hook, "// a hook script from an older badi\n");
		const stale = claudeAdapter.doctor({ target: tmp });
		assert.ok(stale.fail >= 1);
		assert.equal(stale.pass + stale.warn + stale.fail, stale.checks.length);

		claudeAdapter.update({ target: tmp, src: SRC });
		const current = claudeAdapter.doctor({ target: tmp });
		assert.equal(
			current.checks.find((c) => c.label.startsWith("Hook scripts match"))
				.status,
			"pass",
		);
	});
});

describe("cursor adapter", () => {
	let tmp;
	before(() => {
		tmp = mkTmp();
	});
	after(() => rmSync(tmp, { recursive: true, force: true }));

	it("install generates the .cursor/ structure", () => {
		const r = cursorAdapter.install({ target: tmp, src: SRC });
		assert.ok(r.copied > 0);
		assert.ok(existsSync(join(tmp, ".cursor")));
	});

	it("creates the badi-main.mdc rule file", () => {
		const p = join(tmp, ".cursor", "rules", "badi-main.mdc");
		assert.ok(existsSync(p));
		const content = readFileSync(p, "utf-8");
		assert.ok(content.startsWith("---"));
		assert.ok(content.includes("alwaysApply: true"));
	});

	it("copies commands under .cursor/commands/", () => {
		const cmdDir = join(tmp, ".cursor", "commands");
		assert.ok(existsSync(cmdDir));
		const files = readdirSync(cmdDir).filter((f) => f.endsWith(".md"));
		const srcCount = readdirSync(join(SRC, "commands")).filter((f) =>
			f.endsWith(".md"),
		).length;
		assert.equal(files.length, srcCount);
	});

	it("copied commands carry the Cursor preface", () => {
		const cmdDir = join(tmp, ".cursor", "commands");
		const first = readdirSync(cmdDir).find((f) => f.endsWith(".md"));
		const body = readFileSync(join(cmdDir, first), "utf-8");
		assert.ok(body.startsWith("> **Note:** This file was compiled by Badi"));
	});

	it("badi-main.mdc contains alwaysApply: true, no globs line", () => {
		const content = readFileSync(
			join(tmp, ".cursor", "rules", "badi-main.mdc"),
			"utf-8",
		);
		assert.ok(content.includes("alwaysApply: true"));
		assert.equal(content.includes("globs:"), false);
	});

	it("copies mcp.json under .cursor/", () => {
		const p = join(tmp, ".cursor", "mcp.json");
		assert.ok(existsSync(p));
		const obj = JSON.parse(readFileSync(p, "utf-8"));
		assert.ok(obj.mcpServers);
	});

	it("skippedComponents reports hooks + skills", () => {
		const r = cursorAdapter.install({ target: mkTmp(), src: SRC });
		const kinds = r.skippedComponents.map((s) => s.component);
		assert.ok(kinds.includes("hooks"));
		assert.ok(kinds.includes("skills"));
	});

	it("transformCommand does not add the preface twice (idempotent)", () => {
		const original = "# Test\nbody";
		const once = transformCommand(original);
		const twice = transformCommand(once);
		assert.equal(once, twice);
	});

	it("supports.hooks = false, supports.skills = false", () => {
		assert.equal(cursorAdapter.supports.hooks, false);
		assert.equal(cursorAdapter.supports.skills, false);
		assert.equal(cursorAdapter.supports.commands, true);
	});

	it("detect detects .cursor", () => {
		assert.equal(cursorAdapter.detect(tmp), true);
	});

	it("doctor is healthy after install", () => {
		const r = cursorAdapter.doctor({ target: tmp });
		assert.equal(r.fail, 0);
		assert.equal(r.pass + r.warn + r.fail, r.checks.length);
	});

	it("doctor reports fail > 0 for an empty directory", () => {
		const empty = mkTmp();
		try {
			const r = cursorAdapter.doctor({ target: empty });
			assert.ok(r.fail > 0);
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});

	it("dry-run does not modify the disk", () => {
		const empty = mkTmp();
		try {
			cursorAdapter.install({ target: empty, src: SRC, dryRun: true });
			assert.equal(existsSync(join(empty, ".cursor", "rules")), false);
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});
});

describe("gemini adapter", () => {
	let tmp;
	before(() => {
		tmp = mkTmp();
	});
	after(() => rmSync(tmp, { recursive: true, force: true }));

	it("install generates GEMINI.md + .gemini/settings.json", () => {
		const r = geminiAdapter.install({ target: tmp, src: SRC });
		assert.ok(r.copied >= 1);
		assert.ok(existsSync(join(tmp, "GEMINI.md")));
	});

	it("GEMINI.md carries the CLAUDE.md content", () => {
		const content = readFileSync(join(tmp, "GEMINI.md"), "utf-8");
		assert.ok(content.includes("Badi") || content.includes("Is Akisi"));
	});

	it("settings.json is valid JSON", () => {
		const p = join(tmp, ".gemini", "settings.json");
		if (existsSync(p)) {
			assert.doesNotThrow(() => JSON.parse(readFileSync(p, "utf-8")));
		}
	});

	it("skippedComponents reports commands + hooks", () => {
		const r = geminiAdapter.install({ target: mkTmp(), src: SRC });
		const kinds = r.skippedComponents.map((s) => s.component);
		assert.ok(kinds.includes("commands"));
		assert.ok(kinds.includes("hooks"));
		assert.ok(kinds.includes("skills"));
		assert.ok(kinds.includes("subagents"));
	});

	it("supports limits are correct", () => {
		assert.equal(geminiAdapter.supports.commands, false);
		assert.equal(geminiAdapter.supports.hooks, false);
		assert.equal(geminiAdapter.supports.rules, true);
		assert.equal(geminiAdapter.supports.mcp, true);
	});

	it("detect detects GEMINI.md or .gemini", () => {
		assert.equal(geminiAdapter.detect(tmp), true);
	});

	it("doctor is healthy when GEMINI.md exists", () => {
		const r = geminiAdapter.doctor({ target: tmp });
		assert.equal(r.fail, 0);
	});

	it("doctor reports fail > 0 for an empty directory", () => {
		const empty = mkTmp();
		try {
			const r = geminiAdapter.doctor({ target: empty });
			assert.ok(r.fail > 0);
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});
});

describe("init --harness CLI integration", () => {
	it("--harness cursor installs cursor silently", () => {
		const tmp = mkTmp();
		try {
			const out = runCli(["init", "--harness", "cursor", "--no-save"], tmp);
			assert.ok(out.includes("Cursor"));
			assert.ok(existsSync(join(tmp, ".cursor")));
			assert.equal(existsSync(join(tmp, ".claude")), false);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("--harness=gemini equal-form works", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness=gemini", "--no-save"], tmp);
			assert.ok(existsSync(join(tmp, "GEMINI.md")));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("--harness all installs all of them", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness", "all", "--no-save"], tmp);
			assert.ok(existsSync(join(tmp, ".claude")));
			assert.ok(existsSync(join(tmp, ".cursor")));
			assert.ok(existsSync(join(tmp, "GEMINI.md")));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("--harness works comma-separated", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness", "claude,gemini", "--no-save"], tmp);
			assert.ok(existsSync(join(tmp, ".claude")));
			assert.ok(existsSync(join(tmp, "GEMINI.md")));
			assert.equal(existsSync(join(tmp, ".cursor")), false);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("unknown --harness exits 1", () => {
		const tmp = mkTmp();
		try {
			assert.throws(
				() => runCli(["init", "--harness", "bogus", "--no-save"], tmp),
				{ status: 1 },
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("--dry-run does not modify the disk", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness", "cursor", "--dry-run", "--no-save"], tmp);
			assert.equal(existsSync(join(tmp, ".cursor")), false);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("update --harness CLI integration", () => {
	it("errors in a directory without an install", () => {
		const tmp = mkTmp();
		try {
			assert.throws(() => runCli(["update"], tmp), { status: 1 });
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("auto-detects a cursor install", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness", "cursor", "--no-save"], tmp);
			const out = runCli(["update"], tmp);
			assert.ok(out.includes("Cursor"));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("doctor --harness CLI integration", () => {
	it("reports a cursor install correctly", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness", "cursor", "--no-save"], tmp);
			const out = runCli(["doctor"], tmp);
			assert.ok(out.includes("Cursor"));
			assert.ok(out.includes("saglikli") || out.includes("OK"));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("reports a gemini install correctly", () => {
		const tmp = mkTmp();
		try {
			runCli(["init", "--harness", "gemini", "--no-save"], tmp);
			const out = runCli(["doctor", "--harness", "gemini"], tmp);
			assert.ok(out.includes("Gemini"));
			assert.ok(out.includes("GEMINI.md"));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("parseMenuAnswer (offline)", () => {
	const h = [
		{ id: "claude", name: "Claude Code" },
		{ id: "cursor", name: "Cursor" },
		{ id: "gemini", name: "Gemini CLI" },
	];

	it("null (non-TTY) returns the default", () => {
		const { harnesses, error } = parseMenuAnswer(null, "cursor", h);
		assert.equal(error, undefined);
		assert.equal(harnesses.length, 1);
		assert.equal(harnesses[0].id, "cursor");
	});

	it("empty string (Enter) returns the default", () => {
		const { harnesses } = parseMenuAnswer("", "gemini", h);
		assert.equal(harnesses[0].id, "gemini");
	});

	it("numeric menu input selects the matching harness", () => {
		assert.equal(parseMenuAnswer("1", "claude", h).harnesses[0].id, "claude");
		assert.equal(parseMenuAnswer("2", "claude", h).harnesses[0].id, "cursor");
		assert.equal(parseMenuAnswer("3", "claude", h).harnesses[0].id, "gemini");
	});

	it("last+1 number means 'All'", () => {
		const r = parseMenuAnswer(String(h.length + 1), "claude", h);
		assert.equal(r.harnesses.length, 3);
	});

	it("id is also accepted as text (case-insensitive)", () => {
		assert.equal(
			parseMenuAnswer("cursor", "claude", h).harnesses[0].id,
			"cursor",
		);
		assert.equal(
			parseMenuAnswer("GEMINI", "claude", h).harnesses[0].id,
			"gemini",
		);
	});

	it("returns an error for an out-of-range number", () => {
		const r = parseMenuAnswer("9", "claude", h);
		assert.equal(r.harnesses.length, 0);
		assert.match(r.error, /Invalid choice/);
	});

	it("returns an error for a negative / zero number", () => {
		assert.match(parseMenuAnswer("0", "claude", h).error, /Invalid/);
		assert.match(parseMenuAnswer("-1", "claude", h).error, /Invalid/);
	});

	it("returns an error for an unknown id string", () => {
		const r = parseMenuAnswer("bogus", "claude", h);
		assert.equal(r.harnesses.length, 0);
		assert.match(r.error, /Invalid choice/);
	});

	it("falls back to the first item when the default id is not in the list", () => {
		const { harnesses } = parseMenuAnswer(null, "yok", h);
		assert.equal(harnesses[0].id, "claude");
	});
});

describe("preferences env var isolation", () => {
	// The Windows ESM loader does not accept absolute paths ('Received protocol d:').
	// Convert to a file:// URL with pathToFileURL.
	const PREFS_URL = pathToFileURL(
		resolve(__dirname, "..", "lib", "preferences.js"),
	).href;

	it("BADI_PREFS_HOME overrides the home directory for tests", async () => {
		const tmp = mkTmp();
		try {
			// Child ESM import: it gets cached after a dynamic import, so
			// we use execFileSync with env instead of a separate child process.
			const out = execFileSync(
				process.execPath,
				[
					"-e",
					`(async () => {
						const m = await import("${PREFS_URL}");
						m.setPreference("defaultHarness", "cursor");
						console.log(m.getPreference("defaultHarness"));
						console.log(m.PREFS_PATH);
					})();`,
				],
				{
					encoding: "utf-8",
					env: childEnv(tmp),
				},
			);
			const [value, path] = out.trim().split("\n");
			assert.equal(value, "cursor");
			assert.ok(
				path.startsWith(tmp),
				`PREFS_PATH should be under ${tmp}, got ${path}`,
			);
			assert.ok(existsSync(path));
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("setPreference rejects an invalid defaultHarness", async () => {
		const tmp = mkTmp();
		try {
			assert.throws(() => {
				execFileSync(
					process.execPath,
					[
						"-e",
						`(async () => {
							const m = await import("${PREFS_URL}");
							m.setPreference("defaultHarness", "bogus");
						})();`,
					],
					{
						encoding: "utf-8",
						env: childEnv(tmp),
						stdio: "pipe",
					},
				);
			});
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("findRelativeHookCommands — hook path anchoring", () => {
	it("flags a relative `node .claude/hooks/X.mjs` command", () => {
		const settings = {
			hooks: {
				Stop: [
					{
						matcher: "",
						hooks: [{ type: "command", command: "node .claude/hooks/x.mjs" }],
					},
				],
			},
		};
		const offenders = findRelativeHookCommands(settings);
		assert.equal(offenders.length, 1);
		assert.equal(offenders[0], "node .claude/hooks/x.mjs");
	});

	it("accepts a $CLAUDE_PROJECT_DIR-anchored command", () => {
		const settings = {
			hooks: {
				Stop: [
					{
						hooks: [
							{
								type: "command",
								command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/x.mjs"',
							},
						],
					},
				],
			},
		};
		assert.deepEqual(findRelativeHookCommands(settings), []);
	});

	it("accepts the $CLAUDE_PLUGIN_ROOT plugin variant", () => {
		const settings = {
			hooks: {
				Stop: [
					{
						hooks: [
							{
								// biome-ignore lint/suspicious/noTemplateCurlyInString: literal ${CLAUDE_PLUGIN_ROOT} is the shipped plugin-variant form, not JS interpolation
								command: "node ${CLAUDE_PLUGIN_ROOT}/.claude/hooks/x.mjs",
							},
						],
					},
				],
			},
		};
		assert.deepEqual(findRelativeHookCommands(settings), []);
	});

	it("tolerates missing/empty/odd shapes", () => {
		assert.deepEqual(findRelativeHookCommands(undefined), []);
		assert.deepEqual(findRelativeHookCommands({}), []);
		assert.deepEqual(findRelativeHookCommands({ hooks: null }), []);
		assert.deepEqual(findRelativeHookCommands({ hooks: { Stop: "x" } }), []);
	});

	it("the shipped template settings.json is fully anchored", () => {
		const settings = JSON.parse(
			readFileSync(join(SRC, "settings.json"), "utf-8"),
		);
		assert.deepEqual(
			findRelativeHookCommands(settings),
			[],
			"badi's own .claude/settings.json must anchor every hook to $CLAUDE_PROJECT_DIR",
		);
	});
});

describe("hookFilesFromSettings — doctor derives hooks from settings", () => {
	it("extracts hook filenames from wired commands (anchored or relative)", () => {
		const settings = {
			hooks: {
				PreToolUse: [
					{
						hooks: [
							{
								command:
									'node "$CLAUDE_PROJECT_DIR/.claude/hooks/guard-bash.mjs"',
							},
							{ command: "node .claude/hooks/branch-guard.mjs" },
						],
					},
				],
				Stop: [
					{
						hooks: [
							{
								// biome-ignore lint/suspicious/noTemplateCurlyInString: literal ${CLAUDE_PLUGIN_ROOT} is the plugin-variant form, not JS interpolation
								command: "node ${CLAUDE_PLUGIN_ROOT}/.claude/hooks/x.mjs",
							},
						],
					},
				],
			},
		};
		assert.deepEqual(hookFilesFromSettings(settings).sort(), [
			"branch-guard.mjs",
			"guard-bash.mjs",
			"x.mjs",
		]);
	});

	it("dedupes and tolerates odd/empty shapes", () => {
		assert.deepEqual(hookFilesFromSettings(undefined), []);
		assert.deepEqual(hookFilesFromSettings({}), []);
		assert.deepEqual(hookFilesFromSettings({ hooks: { Stop: "x" } }), []);
		const dup = {
			hooks: {
				A: [{ hooks: [{ command: "node .claude/hooks/h.mjs" }] }],
				B: [{ hooks: [{ command: "node .claude/hooks/h.mjs" }] }],
			},
		};
		assert.deepEqual(hookFilesFromSettings(dup), ["h.mjs"]);
	});

	it("derives the real wired set from the shipped settings.json", () => {
		const settings = JSON.parse(
			readFileSync(join(SRC, "settings.json"), "utf-8"),
		);
		const wired = hookFilesFromSettings(settings);
		// 13 default-active hooks ship wired; skill-router is opt-in (not here).
		assert.ok(wired.length >= 13, `only ${wired.length} hooks wired`);
		assert.ok(wired.includes("guard-bash.mjs"));
		assert.ok(wired.includes("inject-active-plan.mjs"));
		assert.ok(!wired.includes("skill-router.mjs"), "skill-router is opt-in");
	});
});

describe("URL guard: the address check", () => {
	const LOCAL = "Local addresses are not supported";
	const PRIVATE = "Private IP addresses are not supported";

	it("refuses local and private addresses in every spelling", () => {
		const refused = {
			"127.0.0.1": LOCAL,
			"127.255.255.254": LOCAL,
			"0.0.0.0": LOCAL,
			"0.1.2.3": LOCAL,
			"::1": LOCAL,
			"0:0:0:0:0:0:0:1": LOCAL,
			"::": LOCAL,
			"::127.0.0.1": LOCAL,
			"::ffff:127.0.0.1": LOCAL,
			"::ffff:7f00:1": LOCAL,
			"0:0:0:0:0:FFFF:7F00:0001": LOCAL,
			"::ffff:0:127.0.0.1": LOCAL,
			"64:ff9b::127.0.0.1": LOCAL,
			"2002:7f00:1::": LOCAL,
			"10.0.0.1": PRIVATE,
			"100.64.0.1": PRIVATE,
			"100.127.255.255": PRIVATE,
			"169.254.169.254": PRIVATE,
			"172.16.0.1": PRIVATE,
			"172.31.255.255": PRIVATE,
			"192.0.0.192": PRIVATE,
			"192.168.1.1": PRIVATE,
			"224.0.0.1": PRIVATE,
			"255.255.255.255": PRIVATE,
			"::ffff:10.0.0.1": PRIVATE,
			"::ffff:169.254.169.254": PRIVATE,
			"64:ff9b::a00:1": PRIVATE,
			"64:ff9b:1::1": PRIVATE,
			"2002:a00:1::1": PRIVATE,
			"fc00::1": PRIVATE,
			"fdff:ffff::1": PRIVATE,
			"fe80::1": PRIVATE,
			"fe80::1%en0": PRIVATE,
			"febf::1": PRIVATE,
			"fec0::1": PRIVATE,
			"ff02::1": PRIVATE,
		};
		for (const [address, reason] of Object.entries(refused)) {
			assert.equal(refusedAddressReason(address), reason, address);
		}
		for (const noAddress of ["", "example.com", "1.2.3", undefined]) {
			assert.equal(refusedAddressReason(noAddress), "Not an IP address");
		}
	});

	it("lets public addresses through, the neighbours of refused ranges too", () => {
		for (const address of [
			"8.8.8.8",
			"1.0.0.1",
			"9.255.255.255",
			"11.0.0.0",
			"100.63.255.255",
			"100.128.0.0",
			"126.255.255.255",
			"128.0.0.1",
			"169.253.255.255",
			"172.15.255.255",
			"172.32.0.0",
			"192.167.255.255",
			"192.169.0.0",
			"223.255.255.255",
			"2606:4700:4700::1111",
			"::ffff:8.8.8.8",
			"64:ff9b::808:808",
			"2002:808:808::1",
			"fbff::1",
		]) {
			assert.equal(refusedAddressReason(address), null, address);
		}
	});

	it("validateUrl applies it to the host as the URL parser reads it", () => {
		for (const [url, message] of [
			["http://localhost/", LOCAL],
			["http://LOCALHOST./", LOCAL],
			["http://api.localhost:8080/", LOCAL],
			["http://[::1]/", LOCAL],
			["http://[::]/", LOCAL],
			["http://[::ffff:127.0.0.1]/", LOCAL],
			["http://127.8.9.10/", LOCAL],
			["http://127.1/", LOCAL],
			["http://2130706433/", LOCAL],
			["http://0x7f.0.0.1/", LOCAL],
			["http://0/", LOCAL],
			["http://100.64.0.1/", PRIVATE],
			["http://[fe80::1]/", PRIVATE],
			["http://[fd00::1]:3000/x", PRIVATE],
			["http://192.168.1.1/", PRIVATE],
			["ftp://example.com/", "Only http/https is supported: ftp:"],
			["not a url", "Invalid URL: not a url"],
		]) {
			assert.throws(() => validateUrl(url), { message }, url);
		}
		// A name that merely starts like a private address is a name.
		for (const url of [
			"https://example.com/a?b=c",
			"https://10.example.com/",
			"https://notlocalhost/",
			"http://8.8.8.8/",
			"http://[2606:4700:4700::1111]/",
		]) {
			assert.equal(validateUrl(url).href, new URL(url).href);
		}
	});
});

describe("URL guard: fetchWithTimeout checks names and redirects", () => {
	const PUBLIC = "93.184.216.34";
	// A resolver and a server that exist only here. `names` maps a host to its
	// addresses, `pages` a URL to its response; both record what was asked.
	function net({ names = {}, pages = {} }) {
		const asked = [];
		const requests = [];
		return {
			asked,
			requests,
			opts: {
				lookup: async (host, options) => {
					asked.push(host);
					assert.equal(options.all, true);
					return (names[host] ?? [PUBLIC]).map((address) => ({ address }));
				},
				fetchImpl: async (url, init) => {
					requests.push({ url, init, headers: new Headers(init.headers) });
					assert.equal(init.redirect, "manual");
					const page = pages[url];
					return page ? page() : new Response("ok");
				},
			},
		};
	}
	const to =
		(location, status = 302) =>
		() =>
			new Response("moved", { status, headers: { location } });

	it("requests a public host once and returns the response", async () => {
		const n = net({});
		const res = await fetchWithTimeout("https://a.example/x", {
			...n.opts,
			userAgent: "test-agent",
			headers: { Accept: "text/plain" },
		});
		assert.equal(await res.text(), "ok");
		assert.deepEqual(n.asked, ["a.example"]);
		assert.equal(n.requests.length, 1);
		assert.equal(n.requests[0].headers.get("user-agent"), "test-agent");
		assert.equal(n.requests[0].headers.get("accept"), "text/plain");
		// The stand-ins are not passed on as fetch options.
		assert.equal("lookup" in n.requests[0].init, false);
		assert.equal("fetchImpl" in n.requests[0].init, false);
	});

	it("does not resolve an address literal, and refuses a private one without a request", async () => {
		const n = net({});
		await fetchWithTimeout("http://8.8.8.8/", n.opts);
		await fetchWithTimeout("http://[2606:4700:4700::1111]/", n.opts);
		assert.deepEqual(n.asked, []);
		assert.equal(n.requests.length, 2);
		await assert.rejects(fetchWithTimeout("http://[::1]/", n.opts), {
			message: "Local addresses are not supported",
		});
		assert.equal(n.requests.length, 2);
	});

	it("refuses a name when any of its addresses is refused", async () => {
		const n = net({
			names: {
				"in.example": [PUBLIC, "10.0.0.5"],
				"six.example": ["::1"],
				"none.example": [],
			},
		});
		await assert.rejects(fetchWithTimeout("https://in.example/", n.opts), {
			message:
				"Fetch: in.example resolves to 10.0.0.5: Private IP addresses are not supported",
		});
		await assert.rejects(fetchWithTimeout("https://six.example/", n.opts), {
			message:
				"Fetch: six.example resolves to ::1: Local addresses are not supported",
		});
		await assert.rejects(fetchWithTimeout("https://none.example/", n.opts), {
			message: "Fetch: none.example has no address",
		});
		assert.deepEqual(n.requests, []);
	});

	it("reports a name that does not resolve in the style of a failed fetch", async () => {
		const n = net({});
		const lookup = async () => {
			throw new Error("getaddrinfo ENOTFOUND gone.example");
		};
		await assert.rejects(
			fetchWithTimeout("https://gone.example/", { ...n.opts, lookup }),
			{ message: "Fetch: getaddrinfo ENOTFOUND gone.example" },
		);
		assert.deepEqual(n.requests, []);
	});

	it("the timeout also ends a lookup that never answers", async () => {
		const n = net({});
		await assert.rejects(
			fetchWithTimeout("https://slow.example/", {
				...n.opts,
				lookup: () => new Promise(() => {}),
				timeoutMs: 1,
			}),
			/^Error: Fetch: .*aborted/,
		);
		assert.deepEqual(n.requests, []);
	});

	it("follows a redirect, relative ones included, and checks each host", async () => {
		const n = net({
			pages: {
				"https://a.example/x/": to("../y", 301),
				"https://a.example/y": to("https://b.example/z"),
				"https://b.example/z": () => Response.json({ done: true }),
			},
		});
		assert.deepEqual(
			await fetchJsonWithTimeout("https://a.example/x/", n.opts),
			{ done: true },
		);
		assert.deepEqual(n.asked, ["a.example", "a.example", "b.example"]);
	});

	it("never requests a refused redirect target", async () => {
		const cases = {
			"http://127.0.0.1:9200/": "Local addresses are not supported",
			"http://[::ffff:a9fe:a9fe]/": "Private IP addresses are not supported",
			"//localhost/": "Local addresses are not supported",
			"http://in.example/":
				"in.example resolves to 192.168.0.9: Private IP addresses are not supported",
			"file:///etc/hosts": "Only http/https is supported: file:",
			"http://[bad": "redirect to an invalid URL: http://[bad",
		};
		for (const [location, reason] of Object.entries(cases)) {
			const n = net({
				names: { "in.example": ["192.168.0.9"] },
				pages: { "https://a.example/": to(location) },
			});
			await assert.rejects(fetchWithTimeout("https://a.example/", n.opts), {
				message: `Fetch: ${reason}`,
			});
			assert.equal(n.requests.length, 1, location);
		}
	});

	it("follows five redirects and gives up at the sixth", async () => {
		const pages = {};
		for (let i = 0; i < 6; i++) {
			pages[`https://a.example/${i}`] = to(`/${i + 1}`);
		}
		const five = net({ pages });
		const res = await fetchWithTimeout("https://a.example/1", five.opts);
		assert.equal(await res.text(), "ok");
		assert.equal(five.requests.length, 6);

		const six = net({ pages });
		await assert.rejects(fetchWithTimeout("https://a.example/0", six.opts), {
			message: "Fetch: more than 5 redirects",
		});
		assert.equal(six.requests.length, 6);
	});

	it("changes the request on the way as fetch does, and keeps credentials with their host", async () => {
		const n = net({
			pages: {
				"https://a.example/same": to("/form", 307),
				"https://a.example/form": to("https://b.example/", 302),
			},
		});
		await fetchWithTimeout("https://a.example/same", {
			...n.opts,
			method: "POST",
			body: "q=1",
			headers: { Authorization: "test", "Content-Type": "text/plain" },
		});
		const [, form, last] = n.requests;
		assert.equal(form.init.method, "POST");
		assert.equal(form.init.body, "q=1");
		assert.equal(form.headers.get("authorization"), "test");
		assert.equal(last.init.method, "GET");
		assert.equal("body" in last.init, false);
		assert.equal(last.headers.get("content-type"), null);
		assert.equal(last.headers.get("authorization"), null);
		assert.ok(last.headers.get("user-agent"));
	});

	it("honours the caller's redirect mode, and leaves a 304 or a redirect without a target alone", async () => {
		const pages = {
			"https://a.example/": to("http://127.0.0.1/"),
			"https://a.example/304": () => new Response(null, { status: 304 }),
			"https://a.example/bare": () => new Response(null, { status: 302 }),
		};
		const n = net({ pages });
		const manual = { ...n.opts, redirect: "manual" };
		const res = await fetchWithTimeout("https://a.example/", manual);
		assert.equal(res.status, 302);
		await assert.rejects(
			fetchWithTimeout("https://a.example/", { ...n.opts, redirect: "error" }),
			{ message: "Fetch: unexpected redirect" },
		);
		for (const [path, status] of [
			["304", 304],
			["bare", 302],
		]) {
			const r = await fetchWithTimeout(`https://a.example/${path}`, n.opts);
			assert.equal(r.status, status);
		}
	});
});
