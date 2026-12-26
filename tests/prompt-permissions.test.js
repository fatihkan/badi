// Permissions and safety rules of the shipped prompt library.
//
// allowed-tools in a skill or command is a grant: Claude Code runs the listed
// tools without a permission prompt while the skill is active. Shipped prompts
// may pre-approve reading, never shell, file writes or network access.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	broadToolGrants,
	parseAllowedTools,
	parseRichFrontmatter,
} from "../lib/skills/schema.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLAUDE = join(ROOT, ".claude");
const VAULT = join(CLAUDE, "skills-vault");
const READ_ONLY = ["Read", "Grep", "Glob"];

// Scoped grants that were reviewed, as "path: rule". Add the reason next to it.
const REVIEWED_SCOPED_GRANTS = [];

function markdownFiles(dir) {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && e.name.endsWith(".md"))
		.map((e) => join(e.parentPath ?? e.path, e.name))
		.sort();
}

const read = (file) => readFileSync(file, "utf-8").replace(/\r\n/g, "\n");

/** The allowed-tools value of a file, or undefined when it grants nothing. */
function grant(file) {
	const text = read(file);
	const value = parseRichFrontmatter(text).meta?.["allowed-tools"];
	const front = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
	// A spelling the parser does not understand must not pass as "no grant".
	if (/allowed-tools/.test(front)) {
		assert.ok(
			parseAllowedTools(value).length > 0,
			`${relative(ROOT, file)}: allowed-tools could not be read`,
		);
	}
	return value;
}

const skills = markdownFiles(VAULT).filter((f) => f.endsWith("SKILL.md"));
const commandDirs = ["commands-vault", "commands"].map((d) => join(CLAUDE, d));
const commands = commandDirs.flatMap(markdownFiles);

describe("shipped prompts: allowed-tools", () => {
	it("finds the library", () => {
		assert.ok(skills.length >= 62, `${skills.length} skills`);
		assert.ok(commands.length >= 2 * 80, `${commands.length} command files`);
	});

	it("no skill or command pre-approves shell, write or network tools", () => {
		const wide = [...skills, ...commands]
			.map((f) => [relative(ROOT, f), broadToolGrants(grant(f))])
			.filter(([, tools]) => tools.length > 0)
			.map(([f, tools]) => `${f}: ${tools.join(" ")}`);
		assert.deepEqual(wide, []);
	});

	it("anything beyond read-only tools is on the reviewed list", () => {
		const extra = [...skills, ...commands].flatMap((f) =>
			parseAllowedTools(grant(f))
				.filter((t) => !READ_ONLY.includes(t))
				.map((t) => `${relative(ROOT, f).replaceAll("\\", "/")}: ${t}`),
		);
		assert.deepEqual(extra, REVIEWED_SCOPED_GRANTS);
	});

	it("both command directories hold the same files with the same grants", () => {
		const [vault, active] = commandDirs.map((dir) =>
			markdownFiles(dir).map((f) => [relative(dir, f), grant(f) ?? null]),
		);
		assert.deepEqual(active, vault);
	});
});

describe("shipped prompts: procedures that need a yes", () => {
	for (const dir of commandDirs) {
		const name = relative(CLAUDE, dir);

		it(`${name}/plugin.md installs through the CLI and leaves hooks to the user`, () => {
			const text = read(join(dir, "plugin.md"));
			assert.match(text, /badi plugin install <source>/);
			assert.match(text, /untrusted content/);
			assert.match(text, /Never edit `\.claude\/settings\.json`/);
			assert.match(text, /Show the full source of the hook/);
			assert.match(text, /explicit yes for \*\*this\*\* hook/);
			assert.doesNotMatch(text, /Add new hook references to settings\.json/);
			assert.doesNotMatch(text, /\b(git clone|npm pack|npm install)\b/);
		});

		it(`${name}/changelog-gen.md never releases on its own`, () => {
			const text = read(join(dir, "changelog-gen.md"));
			assert.match(text, /needs its own explicit yes/);
			assert.match(text, /Never commit on or push to the default branch/);
			assert.match(text, /`\/ship`/);
			assert.doesNotMatch(text, /git push|npm publish|gh release create/);
		});

		it(`${name}/release.md asks before a tag, a release or a publish`, () => {
			const text = read(join(dir, "release.md"));
			const at = text.indexOf("### Step 6: Tag and Release (only on request)");
			assert.ok(at > 0);
			const outside = /git tag v|git push|npm publish|gh release create/;
			assert.doesNotMatch(text.slice(0, at), outside);
			const step = text.slice(at);
			assert.match(step, /needs its own explicit yes/);
			assert.match(step, /Ask, then wait for the answer/);
			assert.match(step, /No answer\s+means no/);
			for (const what of ["Tag", "Create the GitHub release", "Publish"])
				assert.ok(step.includes(`**${what}**`), what);
		});
	}
});

describe("shipped prompts: secrets in scan reports", () => {
	for (const skill of [
		"",
		"sc-orchestrator",
		"sc-report",
		"sc-secrets",
		"sc-verifier",
		"sc-diff-report",
	]) {
		it(`${skill || "security-check"} reports the place, never the value`, () => {
			const text = read(join(VAULT, "security-check", skill, "SKILL.md"));
			const flat = text.replace(/[\s*]+/g, " ");
			assert.match(
				flat,
				/file, (the )?line and (the )?kind( of secret)?( only)?.{0,40}never the value/,
			);
			if (skill !== "sc-verifier") {
				assert.match(
					flat,
					/security-report\/`[^#]{0,160}gitignore|gitignoring[^#]{0,40}security-report\//,
				);
			}
		});
	}
});
