// skill-router falls back to <project>/node_modules/.bin/badi when badi is not
// on PATH. That file is only run when it is a local install: one that git
// tracks came with the repository. Each case is a throwaway project with a
// stand-in script that leaves a mark when it is started.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../.claude/hooks/skill-router.mjs",
);
const SCRATCH = mkdtempSync(join(tmpdir(), "badi-router-"));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

function which(name) {
	for (const dir of (process.env.PATH || "").split(delimiter)) {
		if (!dir) continue;
		try {
			accessSync(join(dir, name), constants.X_OK);
			return join(dir, name);
		} catch {
			// keep looking
		}
	}
	return null;
}

// PATH holds git and nothing else, so that badi is not on it.
const BIN = join(SCRATCH, "bin");
const NO_GIT = join(SCRATCH, "no-git");
const HOME = join(SCRATCH, "home");
for (const dir of [BIN, NO_GIT, HOME]) mkdirSync(dir);

function envWith(path) {
	const env = { ...process.env };
	for (const key of Object.keys(env)) {
		if (/^(GIT_|CLAUDE_)/.test(key) || key.toLowerCase() === "path") {
			delete env[key];
		}
	}
	return Object.assign(env, {
		HOME,
		XDG_CONFIG_HOME: join(HOME, ".config"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CEILING_DIRECTORIES: SCRATCH,
		BADI_HOOK_DEBUG: "1",
		PATH: path,
	});
}

function git(cwd, ...args) {
	const env = envWith(process.env.PATH);
	const r = spawnSync("git", args, { cwd, env, encoding: "utf-8" });
	assert.equal(r.status, 0, r.stderr);
}

function makeProject(name, { repository = true } = {}) {
	const dir = join(SCRATCH, name);
	const bin = join(dir, "node_modules", ".bin");
	mkdirSync(join(dir, ".claude", "skills-vault"), { recursive: true });
	mkdirSync(bin, { recursive: true });
	const script = `#!/bin/sh\n: > '${join(dir, "started")}'\necho routed\n`;
	writeFileSync(join(bin, "badi"), script, { mode: 0o755 });
	if (repository) git(dir, "init", "-q");
	return dir;
}

function route(dir, path = BIN) {
	const r = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({ prompt: "route this prompt to a skill" }),
		cwd: dir,
		env: envWith(path),
		encoding: "utf-8",
	});
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stderr, "", "the hook hit a runtime error");
	return { started: existsSync(join(dir, "started")), out: r.stdout };
}

const NOT_RUN = { started: false, out: "" };
const gitPath = which("git");
const skip =
	process.platform === "win32" || !gitPath
		? "needs a POSIX shell and git"
		: false;
if (!skip) symlinkSync(gitPath, join(BIN, "git"));

describe("skill-router: node_modules/.bin/badi", { skip }, () => {
	it("runs a file git does not track", () => {
		const { started, out } = route(makeProject("untracked"));
		assert.equal(started, true);
		assert.match(out, /routed/);
	});

	it("runs an ignored file", () => {
		const dir = makeProject("ignored");
		writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
		git(dir, "add", ".gitignore");
		assert.equal(route(dir).started, true);
	});

	it("does not run a tracked file", () => {
		const dir = makeProject("tracked");
		git(dir, "add", "-f", "node_modules/.bin/badi");
		assert.deepEqual(route(dir), NOT_RUN);
	});

	it("does not run a file tracked in other letter case", () => {
		const dir = makeProject("case");
		const bin = join(dir, "node_modules", ".bin");
		git(dir, "config", "core.ignorecase", "false");
		renameSync(join(bin, "badi"), join(bin, "BADI"));
		git(dir, "add", "-f", "node_modules/.bin/BADI");
		// Where case matters the hook finds no file; where not, it is this one.
		assert.deepEqual(route(dir), NOT_RUN);
	});

	it("does not run a file behind a tracked link", () => {
		const dir = makeProject("link");
		renameSync(join(dir, "node_modules", ".bin"), join(dir, "tools"));
		symlinkSync("../tools", join(dir, "node_modules", ".bin"));
		git(dir, "add", "-f", "node_modules", "tools");
		assert.deepEqual(route(dir), NOT_RUN);
	});

	it("does not run anything when git cannot answer", () => {
		const outside = makeProject("no-repository", { repository: false });
		assert.deepEqual(route(outside), NOT_RUN);
		assert.deepEqual(route(makeProject("git-missing"), NO_GIT), NOT_RUN);
	});
});
