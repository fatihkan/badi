// What the guards decide when something they rely on fails: a git that is slow,
// hangs or is killed, and a fault in what they do besides deciding (logging,
// looking up the project, counting). A refusal must survive all of it.
// Every command goes to the hook as JSON on stdin. None is executed.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { repositoryOf, startBudget } from "../.claude/hooks/_util.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_DIR = join(ROOT, ".claude", "hooks");
const skip = process.platform === "win32" && "the stand-ins are shell scripts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "badi-guard-faults-")));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));
const HOME = join(SCRATCH, "home");
mkdirSync(HOME);

function which(name) {
	for (const dir of (process.env.PATH || "").split(delimiter)) {
		try {
			accessSync(join(dir, name), constants.X_OK);
			return realpathSync(join(dir, name));
		} catch {
			// keep looking
		}
	}
	throw new Error(`${name} is not installed`);
}

/** A directory that is the whole PATH, with one program in it: `git`. */
function pathWith(name, script) {
	const dir = join(SCRATCH, `bin-${name}`);
	mkdirSync(dir);
	const file = join(dir, "git");
	if (script) writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	else symlinkSync(which("git"), file);
	return dir;
}

const GIT = skip
	? {}
	: {
			fast: pathWith("fast"),
			slow: pathWith("slow", `/bin/sleep 2\nexec '${which("git")}' "$@"`),
			// 40 s, so that nothing is left behind when a test fails.
			never: pathWith(
				"never",
				"trap '' TERM\ni=0\nwhile [ $i -lt 40 ]; do /bin/sleep 1; i=$((i+1)); done",
			),
			killed: pathWith("killed", "kill -KILL $$"),
		};

const BASE = { ...process.env };
for (const key of Object.keys(BASE)) {
	if (/^(GIT_|CLAUDE_|BADI_|NODE_OPTIONS$)/.test(key)) delete BASE[key];
}
const envWith = (path) => ({
	...BASE,
	HOME,
	XDG_CONFIG_HOME: join(SCRATCH, "xdg"),
	GIT_CONFIG_NOSYSTEM: "1",
	PATH: path,
});

function git(cwd, ...args) {
	const env = envWith(GIT.fast);
	const r = spawnSync("git", args, { cwd, env, encoding: "utf-8" });
	assert.equal(r.status, 0, r.stderr);
}

function repository(name, branch, { commit = true } = {}) {
	const dir = join(SCRATCH, name);
	mkdirSync(join(dir, "dist"), { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	if (!commit) return dir;
	writeFileSync(join(dir, "README.md"), "# throwaway\n");
	git(dir, "add", "README.md");
	const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
	git(dir, ...who, "commit", "-q", "--no-verify", "-m", "first");
	git(dir, "branch", "feature/x");
	git(dir, "config", "alias.pf", "push --force");
	if (branch !== "main") git(dir, "checkout", "-q", "-B", branch);
	return dir;
}

/** The reason for refusing, "" when the command is allowed, and the time. */
function ask(hook, command, cwd, path, hooks = HOOKS_DIR) {
	return new Promise((done, fail) => {
		const started = performance.now();
		const child = spawn(process.execPath, [join(hooks, `${hook}.mjs`)], {
			cwd,
			env: envWith(path),
		});
		let out = "";
		child.stdout.on("data", (d) => {
			out += d;
		});
		const stop = setTimeout(() => child.kill("SIGKILL"), 30_000);
		child.on("error", fail);
		child.on("close", (code) => {
			clearTimeout(stop);
			const seconds = (performance.now() - started) / 1000;
			if (code !== 0) return fail(new Error(`${hook}: ${command}: ${code}`));
			const answer = out.trim() ? JSON.parse(out) : {};
			assert.ok(!out || answer.decision === "block");
			done({ reason: answer.reason ?? "", seconds });
		});
		child.stdin.end(JSON.stringify({ tool_input: { command }, cwd }));
	});
}

/** The reasons for each command, all asked for at once. */
async function reasons(hook, commands, cwd, path, hooks) {
	const all = await Promise.all(
		commands.map((c) => ask(hook, c, cwd, path, hooks)),
	);
	return Object.fromEntries(commands.map((c, i) => [c, all[i].reason]));
}

const NO_ANSWER = /^git did not answer in time.*branch is unknown/;

describe("branch-guard and a git that does not answer at once", {
	skip,
}, () => {
	const on = skip
		? {}
		: {
				main: repository("main", "main"),
				feature: repository("feature", "feature/x"),
				release: repository("release", "release/1.2"),
			};
	const COMMANDS = [
		'git commit -m "x"',
		"git push --force",
		"git push -f",
		"git push -f origin feature/x",
		"git push --force origin main",
		"git push origin +HEAD",
		"git push origin HEAD:main",
		"git commit --amend --no-edit && git push",
		"git switch -c feature/new && git commit -m x",
		"git switch main && git push --force",
		"git merge --no-commit feature/x && git commit -m x",
		"cd dist && git commit -m x",
		"cd ~ && git push --force-with-lease",
		"git push",
		"git status",
	];

	for (const branch of ["main", "feature", "release"]) {
		it(`2 s: on ${branch} it decides as with a fast one`, async () => {
			const fast = await reasons(
				"branch-guard",
				COMMANDS,
				on[branch],
				GIT.fast,
			);
			const slow = await reasons(
				"branch-guard",
				COMMANDS,
				on[branch],
				GIT.slow,
			);
			assert.deepEqual(slow, fast);
			assert.equal(fast["git status"], "");
			assert.equal(Boolean(fast["git push --force"]), branch !== "feature");
			assert.equal(Boolean(fast['git commit -m "x"']), branch === "main");
		});
	}

	it("2 s: an alias for a forced push is still found", async () => {
		const { reason } = await ask(
			"branch-guard",
			"git pf origin main",
			on.feature,
			GIT.slow,
		);
		assert.match(reason, /'main' is a protected branch/);
	});

	const DEPENDS = [
		'git commit -m "x"',
		"git push --force",
		"git push -f origin feature/x",
		"git -C . commit -m x",
		"cd dist && git commit -m x",
		// only the second stage sees these
		'git "commit" -m x',
		"git push origin +HEAD",
		"git push origin HEAD:main",
		"git push origin --delete HEAD",
		"git push origin feature/x:HEAD",
		"git checkout README.md && git commit -m x",
		"git switch - && git commit -m x",
	];
	const HARMLESS = [
		"ls -la",
		"npm test",
		"git status",
		"git log --oneline",
		"git push",
		"git push origin feature/x",
		"git push origin +feature/x",
		"git pull --rebase",
		"git switch -c feature/new && git commit -m x",
		"git merge --no-commit feature/x && git commit -m x",
	];
	for (const kind of ["never", "killed"]) {
		it(`${kind}: refuses what depends on the branch, and only that`, async () => {
			const refused = await reasons(
				"branch-guard",
				DEPENDS,
				on.feature,
				GIT[kind],
			);
			const wrong = DEPENDS.filter((c) => !NO_ANSWER.test(refused[c]));
			assert.deepEqual(wrong, []);
			const allowed = await reasons(
				"branch-guard",
				HARMLESS,
				on.main,
				GIT[kind],
			);
			assert.deepEqual(
				HARMLESS.filter((c) => allowed[c]),
				[],
			);
		});
	}

	it("never: what needs no branch is refused as always", async () => {
		const { reason } = await ask(
			"branch-guard",
			"git push origin +main",
			on.feature,
			GIT.never,
		);
		assert.match(reason, /'main' is a protected branch/);
	});

	it("never: both guards decide within a third of their 30 s", async (t) => {
		const many = Array.from({ length: 30 }, (_, i) => `git x${i}`).join("; ");
		for (const hook of ["guard-bash", "branch-guard"]) {
			for (const command of [`${many}; git "commit" -m x`, "git push -f"]) {
				const { seconds } = await ask(hook, command, on.main, GIT.never);
				t.diagnostic(`${hook}: ${seconds.toFixed(1)} s`);
				assert.ok(seconds < 10, `${hook}: ${seconds.toFixed(1)} s`);
			}
		}
	});

	it("outside a repository, and before the first commit, nothing changes", async () => {
		const plain = join(SCRATCH, "plain");
		mkdirSync(plain);
		const commands = ["git commit -m x", "git push --force", "git push -f"];
		for (const path of [GIT.fast, GIT.slow]) {
			assert.deepEqual(await reasons("branch-guard", commands, plain, path), {
				"git commit -m x": "",
				"git push --force": "",
				"git push -f": "",
			});
		}
		const empty = repository("empty", "main", { commit: false });
		const { reason } = await ask(
			"branch-guard",
			"git commit -m x",
			empty,
			GIT.fast,
		);
		assert.match(reason, /'main' is a protected branch/);
	});
});

describe("guard-bash and a git that never answers", { skip }, () => {
	it("decides as with a fast one", async () => {
		const cwd = skip ? "" : repository("bash", "feature/x");
		const commands = [
			"rm -rf dist",
			"rm -fr dist",
			"git push --force",
			'echo x > "/etc/hosts"',
			`cat a > ${JSON.stringify(join(cwd, "out.txt"))}`,
			"ls",
			"git status",
		];
		assert.deepEqual(
			await reasons("guard-bash", commands, cwd, GIT.never),
			await reasons("guard-bash", commands, cwd, GIT.fast),
		);
	});
});

describe("guards: a fault beside the decision", { skip }, () => {
	const cwd = skip ? "" : repository("fault", "main");
	const UTIL = readFileSync(join(HOOKS_DIR, "_util.mjs"), "utf-8");

	/** A copy of the hooks in which one helper throws an ordinary error. */
	function hooksWithout(helper) {
		const dir = join(SCRATCH, `without-${helper}`, ".claude", "hooks");
		cpSync(HOOKS_DIR, dir, { recursive: true });
		const start = new RegExp(`^export function ${helper}\\(.*\\) \\{\\n`, "m");
		assert.match(UTIL, start);
		const broken = UTIL.replace(
			start,
			(line) => `${line}\tthrow new Error("injected");\n`,
		);
		writeFileSync(join(dir, "_util.mjs"), broken);
		return dir;
	}

	const FIRST_STAGE = {
		"guard-bash": ["rm -rf /", "rm -rf dist", "git push --force"],
		"branch-guard": ["git commit -m x", "git push --force", "git push -f"],
	};
	const SECOND_STAGE = {
		"guard-bash": [
			"rm -fr /",
			"rm -fr dist",
			'echo x > "/etc/hosts"',
			'rm -fr dist > "/tmp/x"',
		],
		"branch-guard": ["git push origin +main", 'git "commit" -m x'],
	};
	const besides = ["appendLog", "logPath", "incidentLine", "projectRoot"];
	const counting = ["spend", "startBudget"];
	for (const helper of [...besides, ...counting]) {
		it(`${helper}() fails: the refusals stand`, async () => {
			const hooks = hooksWithout(helper);
			for (const hook of ["guard-bash", "branch-guard"]) {
				const commands = [
					...FIRST_STAGE[hook],
					// Without counting there is no second stage.
					...(besides.includes(helper) ? SECOND_STAGE[hook] : []),
					"ls",
				];
				const whole = await reasons(hook, commands, cwd, GIT.fast);
				const broken = await reasons(hook, commands, cwd, GIT.fast, hooks);
				assert.deepEqual(broken, whole, hook);
				const allowed = commands.filter((c) => !whole[c]);
				assert.deepEqual(allowed, ["ls"], hook);
			}
		});
	}
});

// Set by a git hook that runs the tests; repositoryOf() is called in here.
delete process.env.GIT_DIR;
delete process.env.GIT_WORK_TREE;

describe("the repository of a directory, found on the disk", { skip }, () => {
	it("is the one git finds", () => {
		const outer = repository("outer", "main");
		git(outer, "worktree", "add", "-q", "../linked", "feature/x");
		git(outer, "init", "-q", "dist/nested");
		git(outer, "init", "-q", "--bare", "dist/bare.git");
		// Neither of these is one for git.
		mkdirSync(join(outer, "odd", ".git", "refs"), { recursive: true });
		mkdirSync(join(outer, "odd", "deep"));
		symlinkSync(join(outer, "dist"), join(SCRATCH, "into-outer"));
		mkdirSync(join(SCRATCH, "no-repository"));
		for (const [dir, top] of [
			["outer", "outer"],
			["outer/dist", "outer"],
			["outer/odd/deep", "outer"],
			["outer/dist/nested", "outer/dist/nested"],
			["linked", "linked"],
			["into-outer", "outer"],
			["outer/dist/bare.git", "outer/dist/bare.git"],
			["no-repository", "no-repository"],
		]) {
			startBudget();
			assert.equal(repositoryOf(join(SCRATCH, dir)), join(SCRATCH, top), dir);
			const args = ["rev-parse", "--show-toplevel"];
			const cwd = join(SCRATCH, dir);
			const env = envWith(GIT.fast);
			const r = spawnSync("git", args, { cwd, env, encoding: "utf-8" });
			if (r.status === 0) assert.equal(r.stdout.trim(), join(SCRATCH, top));
			else assert.equal(dir, top);
		}
	});
});
