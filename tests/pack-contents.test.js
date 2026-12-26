// What `npm publish` would ship. Commands that read a template from the package
// worked in a checkout and failed for every npm install, because nothing
// compared the file list with what the code reads.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8"));

describe("npm package contents", () => {
	const cache = mkdtempSync(join(tmpdir(), "badi-pack-"));
	let packed;
	before(() => {
		const out = execFileSync(
			"npm",
			["pack", "--dry-run", "--json", "--ignore-scripts"],
			{
				cwd: ROOT,
				encoding: "utf-8",
				maxBuffer: 64 * 1024 * 1024,
				stdio: ["ignore", "pipe", "ignore"],
				shell: process.platform === "win32",
				env: {
					...process.env,
					npm_config_cache: cache,
					npm_config_offline: "true",
					npm_config_update_notifier: "false",
				},
			},
		);
		packed = JSON.parse(out)[0].files.map((f) => f.path);
	});
	after(() => rmSync(cache, { recursive: true, force: true }));

	it("has every template the CLI reads", () => {
		const templates = [
			"package.json",
			"CLAUDE.md",
			".claude/settings.json",
			".claude/hooks/_util.mjs",
			".claude/commands-vault/start.md",
			"lib/seed/memory.md",
			"lib/seed/knowledge-base.md",
			"lib/seed/knowledge-nominations.md",
			"lib/seed/workspace/TaskBoard.md",
			"dist/github-actions/security-review.yml",
		];
		// `agent create --template <name>`: whatever the command offers.
		const agent = readFileSync(join(ROOT, "lib/commands/agent.js"), "utf-8");
		const table = agent.match(/const TEMPLATES = \{([\s\S]*?)\}/)[1];
		const watchers = [...table.matchAll(/["']([\w-]+\.md)["']/g)];
		assert.ok(watchers.length >= 2);
		for (const [, name] of watchers) templates.push(`.claude/watchers/${name}`);

		// `taste show <id>`: one skill file per variant.
		const taste = readFileSync(join(ROOT, "lib/commands/taste.js"), "utf-8");
		const root = taste.match(/const SKILL_ROOT = join\(PKG_ROOT, ([^)]*)\)/)[1];
		const variants = [...taste.matchAll(/^\t\tid: "([\w-]+)"/gm)];
		assert.equal(variants.length, 9);
		for (const [, id] of variants)
			templates.push([...JSON.parse(`[${root}]`), id, "SKILL.md"].join("/"));

		for (const path of templates) {
			assert.ok(existsSync(join(ROOT, path)), `${path} exists`);
			assert.ok(packed.includes(path), `${path} is not in the package`);
		}
	});

	it("has none of the maintainer's working state", () => {
		const state = [
			/^\.claude\/(?:logs|backups|agent-memory|daily-notes|workspace|plans|plugins)\//,
			/^\.claude\/(?:memory|memory-archive|knowledge-base|knowledge-nominations)\.md$/,
			/^\.claude\/skills\/(?!\.gitkeep$|README\.md$)/,
			/^\.claude\/hooks\/(?:__counter|quality-gate-active|\.badi-hooks-version)/,
			/^\.claude\/watchers\/(?!project-health\.md$|deploy-watchdog\.md$)/,
			/(?:^|\/)settings\.local\.json$/,
			/(?:^|\/)commands\.profile\.json$/,
			/(?:^|\/)\.mcp\.json$/,
			/(?:^|\/)\.env(?:\.[^/]*)?$/,
			/(?:^|\/)\.npmrc$/,
			/^(?:daily-notes|tests|_bootstrap|\.github|\.test-tmp[^/]*)\//,
		];
		const leaked = packed.filter((path) => state.some((re) => re.test(path)));
		assert.deepEqual(leaked, []);
	});

	it("runs nothing when it is installed, packed or fetched from git", () => {
		// npm installs the dev dependencies of a git dependency that has one of
		// prepare, prepack or build, so even an empty one has a cost.
		for (const name of [
			...["preinstall", "install", "postinstall"],
			...["preprepare", "prepare", "postprepare", "prepack", "postpack"],
			"build",
		]) {
			assert.equal(pkg.scripts[name], undefined, name);
		}
	});

	it("the release check packs without running scripts", () => {
		// Their output lands in front of the JSON the check reads.
		const source = readFileSync(join(ROOT, "lib/commands/release.js"), "utf-8");
		assert.match(
			source,
			/"pack",\s*"--dry-run",\s*"--json",\s*"--ignore-scripts"/,
		);
	});

	it("is published with public access and fetches no tool in its scripts", () => {
		assert.deepEqual(pkg.publishConfig, { access: "public" });
		for (const [name, script] of Object.entries(pkg.scripts))
			assert.doesNotMatch(script, /\bnpx\b/, name);
	});
});
