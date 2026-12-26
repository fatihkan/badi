// backup-before-write copies only regular files that are reached from the
// project root through real directories, and the hooks registered for
// NotebookEdit read that tool's own fields.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS_DIR = join(REPO_ROOT, ".claude", "hooks");
const LINKS = {
	skip: process.platform === "win32" && "needs symbolic links and pipes",
};

// As in cli.hooks-node.test.js: not os.tmpdir(), some hooks skip /tmp.
const SANDBOX_BASE = join(REPO_ROOT, ".hook-sandbox");
mkdirSync(SANDBOX_BASE, { recursive: true });
const SANDBOX = mkdtempSync(join(SANDBOX_BASE, "badi-backup-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

/** Nothing of the developer's home, and no GIT_DIR of a calling git hook. */
function hookEnv() {
	const env = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key.startsWith("GIT_")) delete env[key];
	}
	const home = join(SANDBOX, "home");
	return Object.assign(env, {
		HOME: home,
		USERPROFILE: home,
		XDG_CONFIG_HOME: join(home, "xdg"),
		BADI_STATE_HOME: join(home, "state"),
	});
}

let base;
let project;
beforeEach(() => {
	base = mkdtempSync(join(SANDBOX, "case-"));
	project = join(base, "project");
	mkdirSync(join(project, "src"), { recursive: true });
	mkdirSync(join(base, "outside"));
	writeFileSync(join(project, "src", "a.js"), "ordinary\n");
	const init = spawnSync("git", ["init", "-q"], {
		cwd: project,
		env: hookEnv(),
	});
	assert.equal(init.status, 0);
});

function runHook(name, input, cwd = project, timeout = 8000) {
	const r = spawnSync(process.execPath, [join(HOOKS_DIR, `${name}.mjs`)], {
		input: JSON.stringify(input),
		encoding: "utf-8",
		timeout,
		cwd,
		env: hookEnv(),
	});
	assert.equal(r.error, undefined, `${name} did not end by itself`);
	assert.equal(r.status, 0);
	return r.stdout.trim();
}

const edit = (file_path) => ({ tool_name: "Edit", tool_input: { file_path } });
const notebook = (notebook_path, new_source = "print(1)") => ({
	tool_name: "NotebookEdit",
	tool_input: { notebook_path, cell_id: "c1", new_source },
});

/** The contents of all backups of the project. */
function backups() {
	const dir = join(project, ".claude", "backups");
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
		.flatMap((day) =>
			readdirSync(join(dir, day)).map((name) =>
				readFileSync(join(dir, day, name), "utf-8"),
			),
		);
}

describe("backup-before-write: only regular files of the project", () => {
	it("an ordinary file is copied, by absolute and by relative path", () => {
		assert.equal(
			runHook("backup-before-write", edit(join(project, "src", "a.js"))),
			"",
		);
		runHook("backup-before-write", edit("src/a.js"));
		assert.deepEqual(backups(), ["ordinary\n", "ordinary\n"]);
	});

	it(
		"a link to a credential file inside the project is not copied",
		LINKS,
		() => {
			writeFileSync(join(project, ".env.made-up"), "WORD=marmalade\n");
			symlinkSync(".env.made-up", join(project, "settings.txt"));
			for (const file of ["settings.txt", join(project, "settings.txt")]) {
				assert.equal(runHook("backup-before-write", edit(file)), "");
			}
			runHook("backup-before-write", notebook(join(project, "settings.txt")));
			assert.deepEqual(backups(), []);
		},
	);

	it("a file behind a linked directory is not copied", LINKS, () => {
		mkdirSync(join(base, "outside", "deep"));
		writeFileSync(join(base, "outside", "k.txt"), "outside\n");
		writeFileSync(join(base, "outside", "deep", "k.txt"), "outside\n");
		symlinkSync("../outside", join(project, "ext"));
		symlinkSync("src", join(project, "inner"));
		symlinkSync(".", join(project, "self"));
		for (const file of [
			"ext/k.txt",
			"ext/deep/k.txt",
			"inner/a.js",
			"self/src/a.js",
		]) {
			runHook("backup-before-write", edit(file));
			runHook("backup-before-write", edit(join(project, file)));
		}
		assert.deepEqual(backups(), []);
	});

	it(
		"a path that goes back through a link copies the file it was checked for",
		LINKS,
		() => {
			// The system reads ext/../k.txt as the file next to the link's target.
			mkdirSync(join(base, "outside", "deep"));
			writeFileSync(join(base, "outside", "k.txt"), "outside\n");
			symlinkSync("../outside/deep", join(project, "ext"));
			writeFileSync(join(project, "k.txt"), "inside\n");
			runHook("backup-before-write", edit("ext/../k.txt"));
			assert.deepEqual(backups(), ["inside\n"]);
		},
	);

	it("a file outside the project is not copied", () => {
		const file = join(base, "outside", "k.txt");
		writeFileSync(file, "outside\n");
		runHook("backup-before-write", edit(file));
		assert.deepEqual(backups(), []);
	});

	it("a named pipe and a directory end the hook at once", LINKS, () => {
		const pipe = join(project, "pipe.txt");
		assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
		runHook("backup-before-write", edit(pipe), project, 2000);
		runHook("backup-before-write", edit(join(project, "src")), project, 2000);
		assert.deepEqual(backups(), []);
	});

	it("links above the project root do not count", LINKS, () => {
		// One to a directory above the project, one to a directory in it.
		symlinkSync(base, join(SANDBOX, "above"));
		symlinkSync(join(project, "src"), join(base, "direct"));
		const linked = join(SANDBOX, "above", "project");
		runHook("backup-before-write", edit(join(linked, "src", "a.js")), linked);
		runHook("backup-before-write", edit("src/a.js"), linked);
		runHook("backup-before-write", edit(join(base, "direct", "a.js")));
		assert.equal(backups().length, 3);

		// What the project itself links stays out on that way as well.
		writeFileSync(join(base, "outside", "k.txt"), "outside\n");
		symlinkSync(join(base, "outside"), join(project, "src", "ext"));
		runHook(
			"backup-before-write",
			edit(join(linked, "src", "ext", "k.txt")),
			linked,
		);
		runHook("backup-before-write", edit(join(base, "direct", "ext", "k.txt")));
		assert.equal(backups().length, 3);
	});
});

describe("NotebookEdit: notebook_path and new_source are read", () => {
	it("backup-before-write copies the notebook", () => {
		const file = join(project, "n.ipynb");
		writeFileSync(file, '{"cells":[]}\n');
		assert.equal(runHook("backup-before-write", notebook(file)), "");
		assert.deepEqual(backups(), ['{"cells":[]}\n']);
	});

	it("completeness-gate refuses a secret in the cell text", () => {
		const file = join(project, "n.ipynb");
		const fake = ["sk", "live", "madeupwords"].join("_");
		const out = runHook("completeness-gate", notebook(file, `k = "${fake}"`));
		assert.equal(JSON.parse(out).decision, "block");
		assert.match(JSON.parse(out).reason, /Secret detected/);
		assert.equal(runHook("completeness-gate", notebook(file)), "");
	});

	it("completeness-gate decides as for a Write to the same path", () => {
		const long = "line\n".repeat(250);
		const cases = [
			["memory.md", long, true],
			["knowledge-base.md", long, true],
			["settings.json", "{", true],
			["settings.json", "{}", false],
			["n.ipynb", long, false],
		];
		for (const [name, text, refused] of cases) {
			const file = join(project, name);
			const write = runHook("completeness-gate", {
				tool_name: "Write",
				tool_input: { file_path: file, content: text },
			});
			assert.equal(write !== "", refused, name);
			assert.equal(runHook("completeness-gate", notebook(file, text)), write);
		}
	});

	it("log-changes records the path of the notebook", () => {
		runHook("log-changes", notebook("src/n.ipynb"));
		const log = join(project, ".claude", "logs", "audit-trail.md");
		assert.match(
			readFileSync(log, "utf-8"),
			/\| NotebookEdit \| src\/n\.ipynb$/m,
		);
	});
});
