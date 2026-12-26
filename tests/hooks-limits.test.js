// How long a hook can take when what it depends on does not answer.
//
// Claude Code cancels a hook at the timeout in settings.json and goes on without
// it, so every hook has to end by its own limits, well before. Here git, badi and
// npm are stand-ins that ignore SIGTERM and never finish, and files a project can
// bring along are links to a device that never ends.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_DIR = join(ROOT, ".claude", "hooks");
const skip = process.platform === "win32" && "the stand-ins are shell scripts";

const SCRATCH = mkdtempSync(join(tmpdir(), "badi-hook-limits-"));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

const BIN = join(SCRATCH, "bin");
const HOME = join(SCRATCH, "home");
mkdirSync(BIN);
mkdirSync(HOME);
// 40 s, so that nothing is left behind when a test fails.
const DEAF = `#!/bin/sh
trap '' TERM
i=0
while [ $i -lt 40 ]; do /bin/sleep 1; i=$((i+1)); done
`;
for (const name of ["git", "badi", "npm"])
	writeFileSync(join(BIN, name), DEAF, { mode: 0o755 });

const ENV = { ...process.env };
for (const key of Object.keys(ENV)) {
	if (/^(GIT_|CLAUDE_|BADI_|NODE_OPTIONS$)/.test(key)) delete ENV[key];
}
Object.assign(ENV, {
	HOME,
	PATH: BIN,
	XDG_CONFIG_HOME: join(SCRATCH, "xdg"),
});

function project(name) {
	const dir = join(SCRATCH, name);
	for (const sub of ["agents", "hooks", "skills-vault", "commands-vault"])
		mkdirSync(join(dir, ".claude", sub), { recursive: true });
	writeFileSync(join(dir, "a.txt"), "x\n");
	return dir;
}

/** Runs a hook; `signal` is set when it had to be stopped after `limit` ms. */
function run(hook, cwd, input, { limit = 25_000, args = [] } = {}) {
	return new Promise((done) => {
		const started = performance.now();
		const file = join(HOOKS_DIR, `${hook}.mjs`);
		const child = spawn(process.execPath, [...args, file], { cwd, env: ENV });
		let stdout = "";
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		const stop = setTimeout(() => child.kill("SIGKILL"), limit);
		child.on("exit", (_, signal) => {
			clearTimeout(stop);
			const seconds = (performance.now() - started) / 1000;
			setImmediate(() => done({ signal, stdout, seconds }));
		});
		child.stdin.on("error", () => {});
		child.stdin.end(JSON.stringify({ cwd, ...input }));
	});
}

/** The timeout of each hook in the settings badi ships, in seconds. */
function registered() {
	const file = join(ROOT, ".claude", "settings.json");
	const { hooks } = JSON.parse(readFileSync(file, "utf-8"));
	return Object.fromEntries(
		Object.values(hooks)
			.flat()
			.flatMap((group) => group.hooks)
			.map((h) => [/([\w-]+)\.mjs/.exec(h.command)[1], h.timeout]),
	);
}

describe("hooks end by their own limits", { skip }, () => {
	it("when git and badi hang and ignore SIGTERM", async (t) => {
		const cwd = project("deaf");
		const write = {
			tool_name: "Write",
			tool_input: { file_path: join(cwd, "a.txt"), content: "x" },
		};
		const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
		const many = Array.from({ length: 30 }, (_, i) => `git x${i}`).join("; ");
		// skill-router is registered by `badi skills auto on`.
		const timeouts = { ...registered(), "skill-router": 30 };
		const runs = [
			["guard-bash", bash("ls")],
			["guard-bash", bash(many)],
			["branch-guard", bash("git commit -m x")],
			["branch-guard", bash(many)],
			["backup-before-write", write],
			["completeness-gate", write],
			["log-changes", write],
			["track-usage", write],
			["log-failures", { tool_name: "Bash", error: "denied" }],
			["pre-compact-handoff", {}],
			["session-reset", {}],
			["post-compact-resume", {}],
			["log-stop-verdict", {}],
			["inject-active-plan", { prompt: "do this and that" }],
			["skill-router", { prompt: "do this and that" }],
			["dependency-audit", {}],
		];
		const covered = new Set(runs.map(([hook]) => hook));
		assert.deepEqual(
			Object.keys(timeouts).filter((hook) => !covered.has(hook)),
			[],
		);
		await Promise.all(
			runs.map(async ([hook, input]) => {
				const { signal, seconds } = await run(hook, cwd, input);
				t.diagnostic(`${hook}: ${seconds.toFixed(1)} s of ${timeouts[hook]}`);
				assert.equal(signal, null, `${hook} did not end`);
				assert.ok(
					seconds < timeouts[hook] / 2,
					`${hook}: ${seconds.toFixed(1)} s of ${timeouts[hook]}`,
				);
			}),
		);
	});

	it("when the package manager hangs and ignores SIGTERM", () => {
		const cwd = project("deaf-npm");
		const own = { name: "x", version: "1.0.0" };
		writeFileSync(join(cwd, "package.json"), JSON.stringify(own));
		writeFileSync(
			join(cwd, "package-lock.json"),
			JSON.stringify({ ...own, lockfileVersion: 3, packages: { "": own } }),
		);
		// The limit of the hook is 25 s; the runner is called with a short one.
		const util = pathToFileURL(join(HOOKS_DIR, "_util.mjs")).href;
		const script =
			`import { runIsolatedAudit } from ${JSON.stringify(util)};` +
			'console.log(JSON.stringify(runIsolatedAudit(process.argv[1], "npm", 1000)));';
		const started = performance.now();
		const r = spawnSync(
			process.execPath,
			["--input-type=module", "-e", script, cwd],
			{ env: ENV, encoding: "utf-8", timeout: 15_000, killSignal: "SIGKILL" },
		);
		const ms = performance.now() - started;
		assert.equal(r.signal, null, "it did not end");
		assert.equal(
			JSON.parse(r.stdout).reason,
			"npm audit timed out after 1 s",
			r.stderr,
		);
		assert.ok(ms < 10_000, `${Math.round(ms)} ms`);
	});

	it("when a file of the project is a link to a device", async () => {
		const cwd = project("devices");
		const claude = join(cwd, ".claude");
		symlinkSync("/dev/zero", join(claude, "agents", "x.md"));
		symlinkSync("/dev/zero", join(claude, "hooks", "__counter"));
		symlinkSync("/dev/zero", join(claude, ".compaction-occurred"));
		// A small heap: this must not fill the memory when it fails.
		const options = { limit: 15_000, args: ["--max-old-space-size=200"] };
		await Promise.all(
			["session-reset", "log-stop-verdict", "post-compact-resume"].map(
				async (hook) => {
					const { signal, stdout } = await run(hook, cwd, {}, options);
					assert.equal(signal, null, `${hook} did not end`);
					if (hook === "post-compact-resume")
						assert.match(stdout, /after compaction \(unknown\)/);
				},
			),
		);
	});
});

describe("a guard that is out of time before it has begun", { skip }, () => {
	it("refuses", async () => {
		const cwd = project("late");
		// Every look at the clock is ten seconds after the one before.
		const clock = `data:text/javascript,${encodeURIComponent(
			"let t = Date.now(); Date.now = () => (t += 10_000);",
		)}`;
		const input = { tool_input: { command: "git push --force" } };
		for (const hook of ["branch-guard", "guard-bash"]) {
			const r = await run(hook, cwd, input, { args: ["--import", clock] });
			assert.equal(r.signal, null);
			assert.equal(JSON.parse(r.stdout || "{}").decision, "block", hook);
		}
	});
});
