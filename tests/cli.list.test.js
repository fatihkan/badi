import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");

function run(args = []) {
	return execFileSync("node", [CLI, ...args], {
		encoding: "utf-8",
		timeout: 10000,
	});
}

describe("badi list", () => {
	it("lists all components", () => {
		const output = run(["list"]);
		assert.ok(
			output.includes("Agents") ||
				output.includes("Commands") ||
				output.includes("Hook"),
		);
	});

	it("--agents lists agents", () => {
		const output = run(["list", "--agents"]);
		assert.ok(output.includes("Agents"));
	});

	it("--hooks lists hooks", () => {
		const output = run(["list", "--hooks"]);
		assert.ok(output.includes("Hook"));
	});

	it("--skills lists skill categories", () => {
		const output = run(["list", "--skills"]);
		assert.ok(output.includes("Skill"));
	});
});

// Regression: `list --hooks` filtered by `.sh`, but hooks migrated to `.mjs`,
// so it silently reported Hooks (0) on every real install. The pre-existing
// "--hooks lists hooks" test only checked for the word "Hook", so it passed on
// the broken output. This asserts the real count against a fresh install.
describe("badi list --hooks counts real hooks (not zero)", () => {
	let dir;
	before(() => {
		dir = mkdtempSync(join(tmpdir(), "badi-list-hooks-"));
		run(["init", "--harness", "claude", "--target", dir]);
	});
	after(() => rmSync(dir, { recursive: true, force: true }));

	it("reports a double-digit hook count from an installed .claude/", () => {
		const output = run(["list", "--hooks", "--target", dir]);
		const m = output.match(/Hooks \((\d+)\)/);
		assert.ok(m, `expected a "Hooks (N)" line, got:\n${output}`);
		const count = Number(m[1]);
		assert.ok(
			count >= 10,
			`expected the real hook count (>=10), got Hooks (${count}) — the .sh/.mjs filter regressed`,
		);
	});

	it("excludes the _-prefixed shared helper (_util.mjs is not a hook)", () => {
		const output = run(["list", "--hooks", "--target", dir]);
		assert.ok(
			!output.includes("_util"),
			"_util.mjs is a shared helper, not a hook, and must not be listed",
		);
	});
});

describe("badi list does not list through links", {
	skip: process.platform === "win32" && "needs symlinks",
}, () => {
	const DIRS = ["agents", "commands", "hooks", "skills", "plugins"];
	let base;
	let project;
	before(() => {
		base = mkdtempSync(join(tmpdir(), "badi-list-links-"));
		project = join(base, "project");
		mkdirSync(join(project, ".claude"), { recursive: true });
		for (const dir of DIRS) {
			const real = join(base, "outside", dir);
			mkdirSync(join(real, "elsewhere-dir"), { recursive: true });
			writeFileSync(join(real, "elsewhere.md"), "x\n");
			writeFileSync(join(real, "elsewhere.mjs"), "x\n");
			symlinkSync(real, join(project, ".claude", dir));
		}
	});
	after(() => rmSync(base, { recursive: true, force: true }));

	it("names each linked directory and nothing in it", () => {
		const output = run(["list", "--target", project]);
		assert.doesNotMatch(output, /elsewhere/);
		for (const dir of DIRS) {
			assert.ok(
				output.includes(`.claude/${dir} is a symbolic link`),
				`${dir}:\n${output}`,
			);
		}
	});

	it("shows a plugin by its directory name when its manifest is a link", () => {
		const other = join(base, "other");
		const plugin = join(other, ".claude", "plugins", "mine");
		mkdirSync(plugin, { recursive: true });
		const manifest = join(base, "outside", "badi-plugin.json");
		writeFileSync(manifest, '{"name":"elsewhere","version":"9"}');
		symlinkSync(manifest, join(plugin, "badi-plugin.json"));
		const output = run(["list", "--target", other]);
		assert.match(output, /\+ mine\n/);
		assert.doesNotMatch(output, /elsewhere/);
	});

	it("a linked .claude is reported too", () => {
		const third = join(base, "third");
		mkdirSync(third);
		renameSync(join(project, ".claude"), join(base, "moved"));
		symlinkSync(join(base, "moved"), join(third, ".claude"));
		const output = run(["list", "--target", third]);
		assert.match(output, /\.claude is a symbolic link/);
		assert.doesNotMatch(output, /elsewhere/);
	});
});
