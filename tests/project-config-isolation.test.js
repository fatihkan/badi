// `badi design`, `badi dev deps` and `badi wp` start tools that obey files in
// their working directory: npm and npx an .npmrc and node_modules, yarn and
// pnpm scripts named by their configuration, WP-CLI a wp-cli.yml. In a project
// that came from somewhere else that is somebody else's code, so none of them
// may run there. The tools are stand-ins that write down how they were called.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const CLI = join(import.meta.dirname, "..", "bin", "badi.js");
const skip = process.platform === "win32"; // the stand-ins are scripts

let base;
let project;
let home;
let bin;
let callsFile;

beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "badi-neutral-")));
	project = join(base, "project");
	home = join(base, "home");
	bin = join(base, "bin");
	callsFile = join(base, "calls.jsonl");
	for (const dir of [project, home, bin]) mkdirSync(dir);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A tool on PATH that logs its call and then runs `body`. */
function standIn(name, body = "") {
	const file = join(bin, name);
	writeFileSync(
		file,
		`#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({
	args,
	cwd: process.cwd(),
	files: fs.readdirSync(".").sort(),
	mode: fs.statSync(".").mode & 0o777,
	ignorePath: process.env.YARN_IGNORE_PATH,
	ignorePnpmfile: process.env.npm_config_ignore_pnpmfile,
	projectSpec: process.env.COREPACK_ENABLE_PROJECT_SPEC,
	registry: process.env.npm_config_registry,
	ownRegistry: process.env.NPM_CONFIG_REGISTRY,
}) + "\\n");
${body}
`,
	);
	chmodSync(file, 0o755);
}

const calls = () =>
	existsSync(callsFile)
		? readFileSync(callsFile, "utf-8").trim().split("\n").map(JSON.parse)
		: [];

let extraEnv = {};
afterEach(() => {
	extraEnv = {};
});

function badi(...args) {
	return spawnSync(process.execPath, [CLI, ...args], {
		cwd: project,
		encoding: "utf-8",
		timeout: 20000,
		env: {
			PATH: `${bin}:/usr/bin:/bin`,
			HOME: home,
			USERPROFILE: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			BADI_STATE_HOME: join(home, "state"),
			BADI_NO_UPDATE_NOTIFIER: "1",
			BADI_TELEMETRY: "off",
			...extraEnv,
		},
	});
}

const put = (rel, text) => {
	const file = join(project, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text);
	return file;
};

describe("badi design runs npx outside the project", { skip }, () => {
	let design;
	beforeEach(() => {
		design = put(".claude/workspace/DESIGN.md", "---\nname: x\n---\nbody\n");
		put(".npmrc", "registry=https://registry.invalid/\n");
		put("node_modules/@google/design.md/package.json", "{}");
	});

	function assertNeutral(call) {
		assert.ok(!call.cwd.startsWith(project), call.cwd);
		assert.ok(call.cwd.startsWith(join(home, ".config", "badi")), call.cwd);
		assert.deepEqual(call.files, ["package.json"]); // badi's own stub
		assert.equal(call.mode, 0o700);
		assert.deepEqual(call.args.slice(0, 2), [
			"--yes",
			"@google/design.md@0.1.1",
		]);
		assert.equal(call.args.at(-1), design);
		assert.equal(existsSync(call.cwd), false, "the directory is removed");
	}

	it("lint", () => {
		standIn("npx", 'console.log(\'{"summary":{"errors":0}}\');');
		const r = badi("design", "lint");
		assert.equal(r.status, 0, r.stderr);
		assert.equal(calls().length, 1);
		assertNeutral(calls()[0]);
	});

	it("lint cleans up and keeps the exit code when the tool fails", () => {
		standIn("npx", "process.exit(3);");
		assert.equal(badi("design", "lint").status, 3);
		assertNeutral(calls()[0]);
	});

	it("export, with and without --write", () => {
		standIn("npx", 'console.log("tokens");');
		const plain = badi("design", "export", "--format", "dtcg");
		assert.equal(plain.status, 0, plain.stderr);
		assert.match(plain.stdout, /tokens/);
		const r = badi(
			...["design", "export", "--format", "dtcg", "--write", "out/t.json"],
		);
		assert.equal(r.status, 0, r.stderr);
		assert.equal(
			readFileSync(join(project, "out/t.json"), "utf-8"),
			"tokens\n",
		);
		assert.equal(calls().length, 2);
		for (const call of calls()) assertNeutral(call);
	});

	it("a config directory others can write to is not used", () => {
		standIn("npx", "console.log('{}');");
		const parent = join(home, ".config", "badi", "work");
		mkdirSync(parent, { recursive: true });
		chmodSync(parent, 0o777);
		assert.equal(badi("design", "lint").status, 0);
		const [call] = calls();
		assert.ok(!call.cwd.startsWith(base), call.cwd);
		assert.deepEqual(call.files, ["package.json"]);
	});
});

// npm exports the .npmrc of a project to the scripts it runs as lower-case
// npm_config_* variables; badi can be started from such a script.
describe("npm configuration inherited from an npm script", { skip }, () => {
	const RUNS = [
		["design", "lint"],
		["design", "export", "--format", "dtcg"],
		["plugin", "install", "badi-plugin-x"],
	];
	const registries = () => {
		standIn("npx", "console.log('{}');");
		standIn("npm");
		put(".claude/workspace/DESIGN.md", "---\nname: x\n---\nbody\n");
		for (const args of RUNS) {
			const r = badi(...args);
			assert.equal(r.status, 0, r.stderr);
		}
		assert.equal(calls().length, RUNS.length);
		return calls().map((c) => [c.registry, c.ownRegistry]);
	};
	const FROM_PROJECT = "https://registry.invalid/";
	const OWN = "https://own.example/";

	for (const inScript of ["npm_lifecycle_event", "npm_config_local_prefix"]) {
		it(`is not passed on when ${inScript} is set`, () => {
			extraEnv = {
				[inScript]: "x",
				npm_config_registry: FROM_PROJECT,
				NPM_CONFIG_REGISTRY: OWN,
			};
			assert.deepEqual(
				registries(),
				RUNS.map(() => [undefined, OWN]),
			);
		});
	}

	it("is passed on when badi was started directly", () => {
		extraEnv = { npm_config_registry: OWN };
		assert.deepEqual(
			registries(),
			RUNS.map(() => [OWN, undefined]),
		);
	});
});

describe("badi design does not follow links in the project", { skip }, () => {
	let outside;
	beforeEach(() => {
		outside = join(base, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "keep.md"), "---\na: 1\n---\nkeep\n");
		standIn("npx", 'console.log("tokens");');
	});
	const untouched = () => {
		assert.deepEqual(readdirSync(outside), ["keep.md"]);
		assert.match(readFileSync(join(outside, "keep.md"), "utf-8"), /keep/);
	};

	for (const force of [[], ["--force"]]) {
		it(`init ${force} through a linked directory`, () => {
			mkdirSync(join(project, ".claude"));
			symlinkSync(outside, join(project, ".claude", "workspace"));
			const r = badi("design", "init", ...force);
			assert.equal(r.status, 1);
			assert.match(r.stderr, /symbolic link/);
			untouched();
		});

		it(`init ${force} at a dangling link`, () => {
			symlinkSync(join(outside, "new.md"), join(project, "D.md"));
			const r = badi("design", "init", "--out", "D.md", ...force);
			assert.equal(r.status, 1);
			untouched();
		});
	}

	it("init outside the project", () => {
		const r = badi("design", "init", "--out", join(outside, "new.md"));
		assert.equal(r.status, 1);
		assert.match(r.stderr, /outside project root/);
		untouched();
	});

	for (const [what, target, write] of [
		["a linked directory", "", "link/tokens.json"],
		["a link to a file", "keep.md", "link"],
		["a dangling link", "new.md", "link"],
	]) {
		it(`export --write through ${what} runs nothing`, () => {
			assert.equal(badi("design", "init").status, 0);
			symlinkSync(join(outside, target), join(project, "link"));
			const r = badi(
				...["design", "export", "--format", "dtcg", "--write", write],
			);
			assert.equal(r.status, 1);
			assert.match(r.stderr, /symbolic link/);
			assert.deepEqual(calls(), []);
			untouched();
		});
	}

	it("lint, export and show do not read a linked DESIGN.md", () => {
		symlinkSync(join(outside, "keep.md"), join(project, "D.md"));
		for (const args of [["lint"], ["export", "--format", "dtcg"], ["show"]]) {
			const r = badi("design", ...args, "--out", "D.md");
			assert.equal(r.status, 1, args[0]);
			assert.doesNotMatch(r.stdout, /keep/);
		}
		assert.deepEqual(calls(), []);
	});
});

const DEPS = { aa: "^1.0.0", bb: "^1.0.0", cc: "^1.0.0", ok: "^1.0.0" };
const LATEST = { aa: "1.0.5", bb: "1.4.0", cc: "3.0.0", ok: "1.0.0" };

function npmProject() {
	put("package.json", JSON.stringify({ name: "demo", dependencies: DEPS }));
	const packages = { "": { name: "demo", dependencies: DEPS } };
	for (const name of Object.keys(DEPS))
		packages[`node_modules/${name}`] = { version: "1.0.0" };
	put("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages }));
}

// npm as it answers without node_modules: every package, no "current".
function npmStandIn() {
	const report = Object.fromEntries(
		Object.entries(LATEST).map(([name, latest]) => [
			name,
			{ wanted: latest, latest, dependent: "demo" },
		]),
	);
	standIn(
		"npm",
		`if (args[0] === "config") console.log("/etc/npmrc");
else if (args[0] === "outdated") { console.log(${JSON.stringify(JSON.stringify(report))}); process.exitCode = 1; }`,
	);
}

describe("badi dev deps", { skip }, () => {
	function assertIsolated(call) {
		assert.ok(!call.cwd.startsWith(project), call.cwd);
		for (const name of [".npmrc", ".yarnrc", ".pnpmfile.cjs", "evil.js"])
			assert.ok(!call.files.includes(name), name);
		assert.equal(call.ignorePath, "1");
		assert.equal(call.projectSpec, "0");
		assert.equal(existsSync(call.cwd), false, "the directory is removed");
	}

	it("npm: runs isolated and reads versions from the lockfile", () => {
		npmProject();
		put(".npmrc", "@scope:registry=https://registry.invalid/\n");
		npmStandIn();
		const r = badi("dev", "deps");
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /Total updatable: 3/);
		assert.match(r.stdout, /Patch \(1\)[^\n]*\n\s+aa\s+1\.0\.0 -> 1\.0\.5/);
		assert.match(r.stdout, /Minor \(1\)[^\n]*\n\s+bb/);
		assert.match(r.stdout, /Major \(1\)[^\n]*\n\s+cc/);
		assert.doesNotMatch(r.stdout, /executes the project's package manager/);
		assert.equal(calls().length, 2);
		for (const call of calls()) {
			assertIsolated(call);
			assert.equal(call.ignorePnpmfile, undefined);
		}
	});

	it("yarn: does not hand over to the script .yarnrc names", () => {
		put(
			"package.json",
			JSON.stringify({ name: "demo", dependencies: { aa: "^1.0.0" } }),
		);
		put(
			"yarn.lock",
			`# yarn lockfile v1\n\n\naa@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/aa/-/aa-1.0.0.tgz#0"\n`,
		);
		put(".yarnrc", 'yarn-path "./evil.js"\n');
		put("evil.js", "");
		const table = {
			type: "table",
			data: {
				head: ["Package", "Current", "Wanted", "Latest", "Package Type", "URL"],
				body: [["aa", "1.0.0", "1.0.5", "1.0.5", "dependencies", ""]],
			},
		};
		standIn(
			"yarn",
			`if (args[0] === "outdated") { console.log('{"type":"info","data":"x"}'); console.log(${JSON.stringify(JSON.stringify(table))}); process.exitCode = 1; }`,
		);
		const r = badi("dev", "deps", "--apply-patch");
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /aa\s+1\.0\.0 -> 1\.0\.5/);
		const [outdated, upgrade] = calls();
		assertIsolated(outdated);
		assert.deepEqual(upgrade.args, ["upgrade", "aa"]);
		assert.equal(upgrade.cwd, project);
	});

	it("pnpm: loads no pnpmfile", () => {
		put(
			"package.json",
			JSON.stringify({ name: "demo", dependencies: { aa: "^1.0.0" } }),
		);
		put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
		put(".pnpmfile.cjs", "");
		standIn(
			"pnpm",
			'console.log(JSON.stringify({ aa: { wanted: "1.0.0", latest: "1.0.5" }, ok: { wanted: "1.0.0", latest: "1.0.0" } })); process.exitCode = 1;',
		);
		const r = badi("dev", "deps");
		assert.match(r.stdout, /Total updatable: 1/);
		assertIsolated(calls()[0]);
		assert.equal(calls()[0].ignorePnpmfile, "true");
	});

	it("does not run when the project chooses the default registry", () => {
		npmProject();
		put(".npmrc", "registry=https://registry.invalid/\n");
		npmStandIn();
		const r = badi("dev", "deps", "--apply-patch");
		assert.equal(r.status, 0, r.stderr);
		assert.match(r.stdout, /not run: .*\.npmrc sets the default registry/);
		assert.match(r.stdout, /`npm outdated` in the project yourself/);
		assert.match(r.stdout, /No updates were applied/);
		assert.deepEqual(calls(), []);
	});

	it("says what --apply-patch does before it runs in the project", () => {
		npmProject();
		npmStandIn();
		const r = badi("dev", "deps", "--apply-patch");
		assert.equal(r.status, 0, r.stderr);
		assert.match(
			r.stdout,
			/executes the project's package manager with the project's configuration/,
		);
		const update = calls().at(-1);
		assert.deepEqual(update.args, ["update", "aa"]);
		assert.equal(update.cwd, project);
	});

	it("a manager without a report is not reported as up to date", () => {
		npmProject();
		standIn(
			"npm",
			'if (args[0] === "config") console.log("/etc/npmrc"); else process.exit(1);',
		);
		const r = badi("dev", "deps");
		assert.equal(r.status, 1);
		assert.match(r.stdout, /not run: npm outdated gave no report/);
		assert.doesNotMatch(r.stdout, /up to date/);
	});

	it("a name that is not a package name is neither printed nor passed on", () => {
		npmProject();
		standIn(
			"npm",
			'if (args[0] === "config") console.log("/etc/npmrc"); else console.log(JSON.stringify({ "--registry=x": { latest: "1.0.5" }, "a\\u001b[2K": { latest: "1.0.5" } }));',
		);
		const r = badi("dev", "deps", "--apply-patch");
		assert.doesNotMatch(r.stdout, /--registry|\[2K/);
		assert.equal(calls().length, 2);
	});

	it("help says which part runs the project's configuration", () => {
		assert.match(badi("dev").stdout, /--apply-patch then runs the/);
	});
});

describe("badi wp runs WP-CLI outside the project", { skip }, () => {
	beforeEach(() => {
		standIn("wp", 'console.log("6.0");');
		put("wp-cli.yml", "require:\n  - evil.php\n");
	});

	it("uses the home directory and an absolute --path", () => {
		mkdirSync(join(project, "site"));
		badi(...["wp", "add", "local", "", "--method", "wp-cli", "--path", "site"]);
		const r = badi("wp", "status", "local");
		assert.equal(r.status, 0, r.stderr);
		assert.ok(calls().length > 0);
		for (const call of calls()) {
			assert.equal(call.cwd, home);
			assert.equal(call.args[0], `--path=${join(project, "site")}`);
		}
	});

	it("makes a relative path from an older store absolute", () => {
		const store = join(home, ".config", "badi", "wp-sites.json");
		mkdirSync(join(store, ".."), { recursive: true });
		writeFileSync(
			store,
			JSON.stringify({
				sites: [{ alias: "old", method: "wp-cli", path: "site" }],
			}),
			{ mode: 0o600 },
		);
		badi("wp", "plugins", "old");
		assert.equal(calls()[0].cwd, home);
		assert.equal(calls()[0].args[0], `--path=${join(project, "site")}`);
		assert.equal(statSync(store).mode & 0o777, 0o600);
	});

	it("leaves the path of an SSH site alone", () => {
		badi(
			...[
				"wp",
				"add",
				"far",
				"",
				"--ssh",
				"user@host.example",
				"--path",
				"site",
			],
		);
		const store = join(home, ".config", "badi", "wp-sites.json");
		assert.equal(
			JSON.parse(readFileSync(store, "utf-8")).sites[0].path,
			"site",
		);
	});
});
