// init / update must install what the npm tarball ships and nothing else.
//
// The package's own .claude/ is the copy source. In an npm install it holds
// only shipped files. In a source checkout (node bin/badi.js, npm link, an
// image built from the repo) it also holds that checkout's working state, and
// a plain recursive copy used to carry it into every target project.

import assert from "node:assert/strict";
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
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	makeShippedFilter,
	shippedClaudeEntries,
} from "../lib/harnesses/_shipped.js";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const PKG_ROOT = resolve(__dirname, "..");

const claude = (await import("../lib/harnesses/claude.js")).default;
const qwen = (await import("../lib/harnesses/qwen.js")).default;

// A source .claude/ as a used checkout has it: shipped files next to state.
const SHIPPED = [
	"agents/auditor.md",
	"commands/start.md",
	"commands-vault/start.md",
	"hooks/_util.mjs",
	"hooks/guard-bash.mjs",
	"references/design-patterns.md",
	"skills/README.md",
	"skills/.gitkeep",
	"skills-vault/development/SKILL.md",
	"settings.json",
	"command-index.md",
];
// In the package as templates for `badi agent create`, never in a project.
const PACKAGE_ONLY = [
	"watchers/project-health.md",
	"watchers/deploy-watchdog.md",
];
const PRIVATE = [
	"logs/audit-trail.md",
	"logs/incident-log.md",
	"backups/2026-01-01/config.js.120000.bak",
	"agent-memory/auditor/MEMORY.md",
	"daily-notes/010126.md",
	"workspace/launch/PLAN.md",
	"workspace/notes.md",
	"plans/big-change.md",
	"plugins/local-plugin/badi-plugin.json",
	"settings.local.json",
	"commands.profile.json",
	"memory-archive.md",
	"help-doctor.allow.json",
	".compaction-occurred",
	"skills/active-skill/SKILL.md",
	"watchers/personal-watcher.md",
	"hooks/__counter",
	"hooks/quality-gate-active",
];
// Present in a checkout, written from lib/seed/ instead of copied.
const SEEDED = ["memory.md", "knowledge-base.md", "workspace/TaskBoard.md"];
const MARKER = "PRIVATE-CHECKOUT-STATE";

function makeDirtySource() {
	const src = mkdtempSync(join(tmpdir(), "badi-src-"));
	for (const rel of [...SHIPPED, ...PACKAGE_ONLY, ...PRIVATE, ...SEEDED]) {
		const p = join(src, ...rel.split("/"));
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(
			p,
			rel === "settings.json" ? '{"hooks":{}}\n' : `${MARKER} ${rel}\n`,
		);
	}
	return src;
}

function listFiles(root) {
	const out = [];
	const walk = (dir) => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = join(dir, e.name);
			if (e.isDirectory()) walk(p);
			else out.push(relative(root, p).split(sep).join("/"));
		}
	};
	if (existsSync(root)) walk(root);
	return out.sort();
}

describe("shipped filter", () => {
	const isShipped = makeShippedFilter([
		"agents",
		"hooks",
		"skills/README.md",
		"settings.json",
	]);

	it("accepts shipped directories, their contents and shipped files", () => {
		for (const p of [
			"agents",
			"agents/auditor.md",
			"agents/nested/deep.md",
			"hooks/guard-bash.mjs",
			"settings.json",
			"skills/README.md",
		]) {
			assert.equal(isShipped(p), true, p);
		}
	});

	it("descends into a directory that only leads to a shipped file", () => {
		assert.equal(isShipped("skills"), true);
	});

	it("rejects everything else, including look-alike names", () => {
		for (const p of [
			"logs",
			"logs/audit-trail.md",
			"backups/2026-01-01/x.bak",
			"settings.local.json",
			"settings.json.bak",
			"agents-private/x.md",
			"skills/active-skill/SKILL.md",
			"skills/README.md.bak",
			"hooks/__counter",
			"hooks/quality-gate-active",
		]) {
			assert.equal(isShipped(p), false, p);
		}
	});

	it("reads the list from package.json and refuses to guess without it", () => {
		const entries = shippedClaudeEntries();
		assert.ok(entries.includes("agents"));
		assert.ok(entries.includes("settings.json"));
		const empty = mkdtempSync(join(tmpdir(), "badi-nopkg-"));
		try {
			assert.throws(() => shippedClaudeEntries(empty), /package\.json/);
			writeFileSync(join(empty, "package.json"), '{"files":["lib/"]}');
			assert.throws(() => shippedClaudeEntries(empty), /\.claude/);
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});

	it('package.json "files" has no glob under .claude/ (entries are matched literally)', () => {
		const pkg = JSON.parse(
			readFileSync(join(PKG_ROOT, "package.json"), "utf-8"),
		);
		for (const f of pkg.files.filter((x) => x.startsWith(".claude/"))) {
			assert.doesNotMatch(f, /[*?![\]{}]/, f);
		}
	});
});

for (const [label, harness] of [
	["claude", claude],
	["qwen", qwen],
]) {
	describe(`${label} harness: a dirty source checkout`, () => {
		function run(method) {
			const src = makeDirtySource();
			const target = mkdtempSync(join(tmpdir(), "badi-target-"));
			try {
				harness[method]({ target, src });
				return listFiles(join(target, ".claude")).map((rel) => ({
					rel,
					body: readFileSync(join(target, ".claude", rel), "utf-8"),
				}));
			} finally {
				rmSync(src, { recursive: true, force: true });
				rmSync(target, { recursive: true, force: true });
			}
		}

		for (const method of ["install", "update"]) {
			it(`${method} copies the shipped files`, () => {
				const got = run(method).map((f) => f.rel);
				for (const rel of SHIPPED) {
					assert.ok(got.includes(rel), `${rel} should be installed`);
				}
			});

			it(`${method} copies none of the checkout's own state`, () => {
				const files = run(method);
				const got = files.map((f) => f.rel);
				for (const rel of PRIVATE) {
					assert.ok(!got.includes(rel), `${rel} must not be installed`);
				}
				// Whatever did land (including seed files) carries no source text
				// from a non-shipped path.
				for (const f of files) {
					if (SHIPPED.includes(f.rel)) continue;
					assert.ok(
						!f.body.includes(MARKER),
						`${f.rel} was copied from the source checkout`,
					);
				}
			});
		}
	});
}
