// branch-guard has to judge a command by the branch of the repository that git
// will work in. Two ways to get that wrong: an answer for one path is taken for
// another path, and a command that tells git where to look (GIT_DIR, --git-dir,
// a cd into a closed directory) is judged by the working directory.
// Every command goes to the hook as JSON on stdin. None is executed.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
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
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, ".claude", "hooks", "branch-guard.mjs");
const skip = process.platform === "win32" && "needs symbolic links";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "badi-guard-repo-")));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));
const HOME = join(SCRATCH, "home");
mkdirSync(HOME);

const ENV = { ...process.env };
for (const key of Object.keys(ENV)) {
	if (/^(GIT_|CLAUDE_|BADI_|NODE_OPTIONS$)/.test(key)) delete ENV[key];
}
Object.assign(ENV, {
	HOME,
	XDG_CONFIG_HOME: join(SCRATCH, "xdg"),
	GIT_CONFIG_NOSYSTEM: "1",
});

function git(dir, ...args) {
	const own = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
	own.push("-c", "protocol.file.allow=always");
	const cwd = join(SCRATCH, dir);
	const r = spawnSync("git", [...own, ...args], {
		cwd,
		env: ENV,
		encoding: "utf-8",
	});
	assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
}

function repository(name, branch) {
	mkdirSync(join(SCRATCH, name, "src"), { recursive: true });
	git(name, "init", "-q", "-b", "main");
	writeFileSync(join(SCRATCH, name, "README.md"), "# throwaway\n");
	writeFileSync(join(SCRATCH, name, "src", "a"), "a\n");
	git(name, "add", ".");
	git(name, "commit", "-q", "--no-verify", "-m", "first");
	git(name, "branch", "feature/x");
	git(name, "branch", "feature/y");
	git(name, "config", "alias.pf", "push --force");
	if (branch !== "main") git(name, "checkout", "-q", "-B", branch);
}

if (!skip) {
	repository("main", "main");
	repository("feat", "feature/x");
	repository("other", "feature/x");
	repository("release", "release/1.2");
	// Worktrees, beside the repository and inside it.
	repository("wtA", "feature/x");
	git("wtA", "worktree", "add", "-q", "../wtA-main", "main");
	repository("wtB", "main");
	git("wtB", "worktree", "add", "-q", "../wtB-feat", "feature/x");
	repository("wtC", "feature/x");
	git("wtC", "worktree", "add", "-q", "inner", "main");
	// A submodule on main in a repository on a feature branch.
	repository("supF", "feature/x");
	git("supF", "submodule", "--quiet", "add", "../main", "sub");
	git("supF/sub", "checkout", "-q", "main");
	// A git directory kept elsewhere, named by a `.git` file.
	repository("relM", "main");
	renameSync(join(SCRATCH, "relM", ".git"), join(SCRATCH, "store.git"));
	writeFileSync(join(SCRATCH, "relM", ".git"), "gitdir: ../store.git\n");
	// A bare repository in another one, with a link for its HEAD.
	repository("hlF", "feature/x");
	git("hlF", "clone", "-q", "--bare", "../main", "bare.git");
	const bare = join(SCRATCH, "hlF", "bare.git");
	mkdirSync(join(bare, "refs", "heads"), { recursive: true });
	writeFileSync(
		join(bare, "refs", "heads", "main"),
		`${git("main", "rev-parse", "main")}\n`,
	);
	rmSync(join(bare, "HEAD"));
	symlinkSync("refs/heads/main", join(bare, "HEAD"));
}

/** The reason branch-guard gives for refusing `command` in `dir`, or "". */
function ask(dir, command, env = {}) {
	const cwd = join(SCRATCH, dir);
	return new Promise((done, fail) => {
		const child = spawn(process.execPath, [HOOK], {
			cwd,
			env: { ...ENV, ...env },
		});
		let out = "";
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.on("error", fail);
		child.on("close", (code) => {
			if (code !== 0) return fail(new Error(`${command}: exit ${code}`));
			done(out.trim() ? JSON.parse(out).reason : "");
		});
		child.stdin.end(JSON.stringify({ tool_input: { command }, cwd }));
	});
}

/** Those of the commands for which the reason does not match. */
async function wrong(dir, commands, expected, env) {
	const left = [...commands];
	const found = [];
	const worker = async () => {
		while (left.length) {
			const command = left.shift();
			const reason = await ask(dir, command, env);
			if (!expected.test(reason)) found.push({ dir, command, reason });
		}
	};
	await Promise.all(Array.from({ length: 8 }, worker));
	return found;
}

const PROTECTED = /^'main' is a protected branch/;
const UNCLEAR = /^It cannot be told .* branch is unknown/;
const REFUSED = /./;
const ALLOWED = /^$/;

describe("branch-guard: one path does not answer for another", { skip }, () => {
	it("a path without a branch, before a commit or a push", async () => {
		const groups = [];
		const file = join(ROOT, "tests", "fixtures", "guard-repository.txt");
		for (const line of readFileSync(file, "utf-8").split("\n")) {
			if (!line || line.startsWith("## ")) continue;
			const head = /^@(refused|allowed) (.+)$/.exec(line);
			if (head) groups.push({ kind: head[1], dir: head[2], commands: [] });
			else groups.at(-1).commands.push(line);
		}
		const all = groups.flatMap((g) => g.commands);
		assert.equal(all.length, 175);
		for (const { kind, dir, commands } of groups) {
			const expected = kind === "refused" ? PROTECTED : ALLOWED;
			assert.deepEqual(await wrong(dir, commands, expected), []);
		}
	});

	it("a bare repository whose HEAD is a link, inside another one", async () => {
		const commands = [
			"git -C bare.git push origin +HEAD",
			"git switch feature/y; git -C bare.git push origin +HEAD",
			"git switch feature/y; git -C bare.git push --force",
			"git switch feature/y; cd bare.git; git push origin +HEAD",
			"git switch feature/y; git -C bare.git commit -m x",
		];
		assert.deepEqual(await wrong("hlF", commands, PROTECTED), []);
	});

	it("a switch still counts in the whole repository", async () => {
		const switched = [
			"git switch -c feature/new && git commit -m x",
			"git switch -c feature/new && cd src && git commit -m x",
			"cd src && git checkout -b feature/new && cd .. && git commit -m x",
		];
		assert.deepEqual(await wrong("main", switched, ALLOWED), []);
		const back = [
			"git switch main && cd src && git commit -m x",
			"cd src && git switch main && cd .. && git push origin +HEAD",
			"git -C src switch main; git commit -m x",
		];
		assert.deepEqual(await wrong("feat", back, PROTECTED), []);
	});
});

describe("branch-guard: a command that says where git has to look", {
	skip,
}, () => {
	const LAST = [
		"git commit -m x",
		"command git 'commit' -m x",
		"git push --force",
		"git push origin +HEAD",
	];
	const NAMED = [
		"../main/.git",
		"../wtA-main/.git", // a file, in a linked worktree
		"../supF/sub/.git", // a file, in a submodule
		"../relM/.git",
		"../wtA/.git/worktrees/wtA-main",
		"$PWD/../main/.git",
	];

	it("a repository on main, named in every way", async () => {
		const commands = NAMED.flatMap((dir) =>
			LAST.flatMap((last) => [
				`GIT_DIR=${dir} ${last}`,
				`env GIT_DIR=${dir} ${last}`,
				`export GIT_DIR=${dir}; ${last}`,
				last.replace("git ", `git --git-dir=${dir} `),
				last.replace("git ", `git --git-dir ${dir} --work-tree . `),
			]),
		);
		assert.deepEqual(await wrong("feat", commands, PROTECTED), []);
	});

	it("the less usual ways to set a variable", async () => {
		const commands = [
			'export GIT_DIR="../main/.git" && git commit -m x',
			'export "GIT_DIR=../main/.git"; git commit -m x',
			"GIT_DIR=../main/.git; export GIT_DIR; git commit -m x",
			"declare -x GIT_DIR=../main/.git; git commit -m x",
			"set -a; GIT_DIR=../main/.git; set +a; git commit -m x",
			"D=../main; GIT_DIR=$D/.git git commit -m x",
			"GIT_WORK_TREE=. GIT_DIR=../main/.git git commit -m x",
			"env -i GIT_DIR=../main/.git git commit -m x",
			"env -S 'GIT_DIR=../main/.git git commit -m x'",
			"sudo GIT_DIR=../main/.git git commit -m x",
			"GIT_DIR=../main/.git sh -c 'git commit -m x'",
			"GIT_DIR=../main/.git nohup git push -f",
			"(export GIT_DIR=../main/.git; cd src; cd ..; git commit -m x)",
			"GIT_DIR=.git git -C ../main commit -m x",
			"git --git-dir=.git -C ../main commit -m x",
			"cd ../main && git --bare --git-dir=.git commit -m x",
			"GIT_DIR=../main/.git git pf",
			"git --git-dir=../wtA-main/.git -c alias.zz='push -f' zz",
		];
		assert.deepEqual(await wrong("feat", commands, PROTECTED), []);
		const release = [
			"GIT_DIR=../release/.git git push --force",
			"git --git-dir=../release/.git push origin +HEAD",
		];
		assert.deepEqual(await wrong("feat", release, /^'release\/1.2' is/), []);
	});

	it("a place that cannot be told: refused, the branch is unknown", async () => {
		const commands = [
			"GIT_DIR=$NOWHERE_SET git commit -m x",
			"GIT_DIR=$(cat dir.txt) git push --force",
			"git --git-dir=$NOWHERE_SET commit -m x",
			"git --git-dir=../not-there/.git push -f",
			"git --work-tree=$NOWHERE_SET commit -m x",
			"GIT_COMMON_DIR=$NOWHERE_SET git push origin +HEAD",
			"test -d x && export GIT_DIR=../other/.git; git commit -m x",
			"git --git-dir=$NOWHERE_SET push origin HEAD:main",
			// The same repository under another name was switched.
			"git --git-dir=.git switch main; git commit -m x",
			"git switch main; git --git-dir=$PWD/.git --work-tree=. push -f",
		];
		const found = await wrong("feat", commands, UNCLEAR);
		assert.deepEqual(
			found.filter(({ reason }) => !PROTECTED.test(reason)),
			[],
		);
	});

	it("what the working directory alone says is still refused", async () => {
		const commands = LAST.flatMap((last) => [
			`GIT_DIR=../feat/.git ${last}`,
			`export GIT_DIR=../feat/.git; ${last}`,
			`GIT_DIR=../feat/.git git switch feature/y; ${last}`,
			`git --git-dir=../feat/.git switch feature/y; ${last}`,
		]);
		assert.deepEqual(await wrong("main", commands, REFUSED), []);
	});

	it("nothing else is refused", async () => {
		const commands = [
			"GIT_DIR=../other/.git git commit -m x",
			"git --git-dir=../other/.git --work-tree=../other commit -m x",
			"git --git-dir=../wtB-feat/.git push --force",
			"export GIT_DIR=../other/.git; git commit -m x && git push -f",
			"GIT_WORK_TREE=. git commit -m x",
			"git --git-dir=.git --work-tree=. commit -m x",
			"GIT_DIR=../main/.git git status; git commit -m x",
			"GIT_DIR=../main/.git git push; git push --force",
			"(export GIT_DIR=../main/.git; git log); git commit -m x",
			"export GIT_DIR=../main/.git; git log; unset GIT_DIR; git commit -m x",
			"unset GIT_DIR GIT_WORK_TREE; git commit -m x",
			"GIT_DIR=$(git rev-parse --git-dir); ls $GIT_DIR/hooks; git commit -m x",
			"git --git-dir=$NOWHERE_SET log",
			"git --git-dir=$NOWHERE_SET push origin feature/x",
			"export GIT_DIR=../main/.git; git switch -c feature/z; git commit -m x",
			"git --git-dir=../main/.git switch -c f && git --git-dir=../main/.git commit",
		];
		assert.deepEqual(await wrong("feat", commands, ALLOWED), []);
	});

	it("variables the hook itself was started with", async () => {
		const env = { GIT_DIR: join(SCRATCH, "main", ".git") };
		assert.deepEqual(await wrong("feat", LAST, PROTECTED, env), []);
		const without = [
			"unset GIT_DIR; git push --force",
			"env -u GIT_DIR git commit -m x",
		];
		const there = { GIT_DIR: join(SCRATCH, "other", ".git") };
		assert.deepEqual(await wrong("main", without, REFUSED, there), []);
		assert.deepEqual(await wrong("feat", without, ALLOWED, there), []);
	});
});

describe("branch-guard: a directory that cannot be entered", {
	skip: skip || (process.getuid?.() === 0 && "root can enter every directory"),
}, () => {
	it("a commit or a forced push there is refused", async () => {
		for (const repo of ["main", "feat"]) {
			mkdirSync(join(SCRATCH, repo, "locked", "in"), { recursive: true });
			chmodSync(join(SCRATCH, repo, "locked"), 0o000);
		}
		try {
			const into = ["cd locked", "pushd locked", "cd locked/in", "cd ./locked"];
			const last = [
				"git commit -m x",
				"git 'commit' -m x",
				"git push --force",
				"git push origin +HEAD",
				"cd .. ; git commit -m x",
			];
			const commands = into.flatMap((cd) =>
				last.flatMap((c) => [`${cd}; ${c}`, `${cd} && ${c}`]),
			);
			commands.push("env -C locked git commit -m x");
			for (const repo of ["main", "feat"]) {
				assert.deepEqual(await wrong(repo, commands, REFUSED), []);
			}
			assert.deepEqual(
				await wrong("feat", ["cd locked; git commit -m x"], UNCLEAR),
				[],
			);
			const harmless = [
				"cd locked; ls",
				"cd locked; git status; git push",
				"(cd locked; ls); git commit -m x",
				"ls locked; git commit -m x",
				'cd locked; cd "$HOME/../feat"; git commit -m x',
				// Not there at all: as if there were no cd.
				"cd not-there; git commit -m x",
			];
			assert.deepEqual(await wrong("feat", harmless, ALLOWED), []);
			const same = ["cd not-there; git commit -m x"];
			assert.deepEqual(await wrong("main", same, PROTECTED), []);
		} finally {
			for (const repo of ["main", "feat"]) {
				chmodSync(join(SCRATCH, repo, "locked"), 0o700);
			}
		}
	});
});
