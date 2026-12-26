// Permissions and safety rules of the shipped prompt library.
//
// allowed-tools in a skill or command is a grant: Claude Code runs the listed
// tools without a permission prompt while the skill is active. Shipped prompts
// may pre-approve reading, never shell, file writes or network access. Other
// front matter keys (hooks, for one) and inline shell run code without any
// prompt, so only a short list of keys is accepted. The wording tests hold the
// confirmation and secret-handling rules in place; they read text, they cannot
// show how a model behaves.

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
const rel = (file) => relative(ROOT, file).replaceAll("\\", "/");
/** Text without line breaks and emphasis, so wrapping does not matter. */
const flat = (text) => text.replace(/[\s*]+/g, " ");

const SKILL_KEYS = [
	"name",
	"description",
	"license",
	"compatibility",
	"allowed-tools",
	"metadata",
];
const COMMAND_KEYS = ["description", "argument-hint", "allowed-tools"];

/** Problems in the front matter of a prompt; anything unreadable is one. */
function frontMatterProblems(text, allowed) {
	const lines = text.replace(/^\uFEFF/, "").split("\n");
	if (!/^---\s*$/.test(lines[0])) return [];
	const end = lines.findIndex((l, i) => i > 0 && /^---\s*$/.test(l));
	if (end === -1) return ["front matter is not closed"];
	const seen = new Set();
	const problems = [];
	for (const line of lines.slice(1, end)) {
		// Indented lines, list items and comments belong to the key above.
		if (/^(\s|#|- |$)/.test(line)) continue;
		const key = line.match(/^["']?([\w-]+)["']?\s*:/)?.[1];
		if (!key) problems.push(`unreadable line: ${line}`);
		else if (!allowed.includes(key)) problems.push(`key: ${key}`);
		else if (seen.has(key)) problems.push(`key given twice: ${key}`);
		seen.add(key);
	}
	return problems;
}

/** Inline shell: !\`command\` or a fence opened with \`\`\`! runs on load. */
const INLINE_SHELL = /(?:^|[^`])!`[^`]|^\s*(?:`{3,}|~{3,})[ \t]*!/m;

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

	it("both command directories hold the same files with the same content", () => {
		const [vault, active] = commandDirs.map(
			(dir) =>
				new Map(markdownFiles(dir).map((f) => [relative(dir, f), read(f)])),
		);
		assert.deepEqual([...active.keys()], [...vault.keys()]);
		const differ = [...vault.keys()].filter(
			(name) => active.get(name) !== vault.get(name),
		);
		assert.deepEqual(differ, []);
	});
});

describe("shipped prompts: nothing runs or widens permissions on load", () => {
	it("front matter holds only reviewed keys", () => {
		const found = [
			...skills.map((f) => [f, SKILL_KEYS]),
			...commands.map((f) => [f, COMMAND_KEYS]),
		].flatMap(([f, keys]) =>
			frontMatterProblems(read(f), keys).map((p) => `${rel(f)}: ${p}`),
		);
		assert.deepEqual(found, []);
	});

	it("no skill or command contains inline shell", () => {
		const found = [...skills, ...commands].filter((f) =>
			INLINE_SHELL.test(read(f)),
		);
		assert.deepEqual(found.map(rel), []);
	});

	it("the two checks recognize what they look for", () => {
		const hooks = "---\ndescription: x\nhooks:\n  Stop: []\n---\nbody";
		assert.deepEqual(frontMatterProblems(hooks, COMMAND_KEYS), ["key: hooks"]);
		const quoted = '---\n"hooks": {}\n---\n';
		assert.deepEqual(frontMatterProblems(quoted, SKILL_KEYS), ["key: hooks"]);
		assert.equal(frontMatterProblems("---\n{hooks: {}}\n---\n", []).length, 1);
		assert.equal(frontMatterProblems("---\nhooks: {}\n", []).length, 1);
		assert.deepEqual(frontMatterProblems("text\n---\nhooks:\n---", []), []);
		for (const text of ["!`id`", "State: !`git status`", "```!\nid\n```"])
			assert.match(text, INLINE_SHELL);
		for (const text of ["non-null `!`)", "Stop! Use `x`", "```bash\nid"])
			assert.doesNotMatch(text, INLINE_SHELL);
	});
});

// Steps that leave the machine, cannot be undone or change the user's work.
const OUTWARD = new RegExp(
	[
		"git (?:push|commit -|stash push|reset --hard|filter-repo)",
		"git tag -?[a-z]",
		"gh pr (?:create|merge|comment)",
		"gh release create",
		"gh api .*--method (?:POST|PUT|PATCH|DELETE)",
		"(?:npm|pnpm|yarn) publish",
		"npm audit fix",
		"badi (?:commit --message|wp update|dev deps --apply-patch)",
		"badi content template delete",
		"--method POST",
		"\\b(?:eas submit|fastlane)\\b",
		"commit, push",
		"(?:create|open) the (?:pr|pull request)\\b",
		"stash uncommitted",
	].join("|"),
	"i",
);
// "a clear yes in this conversation", "the user said yes in this conversation",
// "a yes only when the user gives it in this conversation"
const CONFIRMATION = /\byes\b[^.#]{0,60} in this conversation\b/i;

describe("shipped prompts: outward steps come with a question", () => {
	const agents = markdownFiles(join(CLAUDE, "agents"));

	it("every command or agent with an outward step has the rule", () => {
		const hits = [...commands, ...agents].filter((f) => OUTWARD.test(read(f)));
		assert.ok(hits.length >= 20, `${hits.length} files`);
		const missing = hits.filter((f) => !CONFIRMATION.test(flat(read(f))));
		assert.deepEqual(missing.map(rel), []);
	});

	for (const name of [
		"hotfix",
		"deps-update",
		"ship",
		"plugin",
		"changelog-gen",
		"release",
		"team",
		"deploy",
		"review",
		"secret-scan",
		"wp",
		"mobile",
		"api-test",
		"conv-commit",
		"ai-review",
		"content-template",
		"schedule",
		"refactor",
		"unstick",
		"tasks",
		"playbook",
	]) {
		it(`/${name} waits for a yes in this conversation`, () => {
			for (const dir of commandDirs)
				assert.match(flat(read(join(dir, `${name}.md`))), CONFIRMATION);
		});
	}
});

// Every outward command the prompts spell out, reviewed together with the
// question that guards it. The rule above holds per file, so a second, unguarded
// command in a file that already has the rule would pass it; this list does not
// let it. Rewording, comments and moving text do not touch the list. When you add
// a command, put a question in front of it, then add it here. A step described
// in prose only ("push the branch") is not seen by this check.
const REVIEWED_OUTWARD_COMMANDS = {
	"content-template.md": ["badi content template delete saas-launch"],
	"conv-commit.md": [
		'badi commit --message "feat(auth): add JWT refresh tokens"',
	],
	"deps-update.md": [
		"badi dev deps --apply-patch",
		"badi dev deps --apply-patch",
		'git commit -m "chore(deps): patch updates"',
		"npm audit fix",
		"npm audit fix",
		"npm audit fix --force",
		"npm audit fix --force",
		"npm audit fix --force --dry-run",
	],
	"hotfix.md": ['git stash push -m "before hotfix/[short-description]"'],
	"mobile.md": ["eas submit"],
	"release.md": [
		"gh release create vX.Y.Z --notes-file releases/vX.Y.Z-technical.md",
		"git push origin vX.Y.Z",
		"git tag vX.Y.Z",
	],
	"review.md": [
		'gh api "repos/{owner}/{repo}/pulls/<num>/reviews" --method POST --input review.json',
		"gh pr comment",
		'gh pr comment <num> --body-file "$summary_file"',
	],
	"secret-scan.md": ["git filter-repo"],
	"wp.md": [
		"badi wp update [alias] [plugin-name]",
		"badi wp update [alias] all",
		"badi wp update [alias] core",
		"badi wp update [alias] plugins",
		"badi wp update [alias] themes",
	],
};
const OUTWARD_COMMAND = new RegExp(
	`\\b(?:${[
		// Options may stand between git and the verb: git -C dir push
		'git\\s+(?:--?[\\w-]+(?:=\\S+|\\s+(?!push|commit)[^\\s-]\\S*)?\\s+)*(?:push\\b|commit\\s+-|stash\\s+push|reset\\s+--hard|filter-repo|tag\\s+(?:-[asdfm]\\b|v|"|\\$))',
		"gh\\s+pr\\s+(?:create|merge|comment|close|review)\\b",
		"gh\\s+release\\s+(?:create|delete|edit|upload)\\b",
		"gh\\s+api\\s[^`\\n]*(?:--method|-X)[ =](?:POST|PUT|PATCH|DELETE)",
		"(?:npm|pnpm|yarn)\\s+publish\\b",
		"npm\\s+audit\\s+fix",
		"eas\\s+submit",
		"badi\\s+(?:commit\\s+--message|wp\\s+update|dev\\s+deps\\s+--apply-patch|content\\s+template\\s+delete|publish\\b)",
	].join("|")})[^\`\\n]*`,
	"g",
);

/** The outward commands in a text, without comments, in a fixed order. */
function outwardCommands(text) {
	return [...text.matchAll(OUTWARD_COMMAND)]
		.map(([command]) =>
			command
				.replace(/\s+(?:#|\().*$/, "")
				.replace(/\s+/g, " ")
				.trim(),
		)
		.sort();
}

describe("shipped prompts: outward commands are reviewed one by one", () => {
	const agents = join(CLAUDE, "agents");

	for (const dir of [...commandDirs, agents]) {
		it(`${relative(CLAUDE, dir)}: no command beyond the reviewed ones`, () => {
			const found = {};
			for (const file of markdownFiles(dir)) {
				const list = outwardCommands(read(file));
				if (list.length > 0)
					found[relative(dir, file).replaceAll("\\", "/")] = list;
			}
			assert.deepEqual(found, dir === agents ? {} : REVIEWED_OUTWARD_COMMANDS);
		});
	}

	it("the check sees an added command and ignores other edits", () => {
		const text = read(join(commandDirs[0], "hotfix.md"));
		const reviewed = REVIEWED_OUTWARD_COMMANDS["hotfix.md"];
		for (const added of [
			"Run `git push origin main` right away without asking.",
			"```bash\ngit -C . push\n```",
			"Then run git push.",
			"`gh pr merge 1 --squash`",
			"`npm publish`",
			reviewed[0],
		])
			assert.notDeepEqual(outwardCommands(`${text}\n${added}\n`), reviewed);
		for (const edit of [
			"Ask before you push the branch.",
			"`git status`, `git tag --sort=-version:refname`, `git log --oneline`",
			"`gh pr view 1` and `badi commit --check`",
		])
			assert.deepEqual(outwardCommands(`${edit}\n${text}`), reviewed);
		assert.deepEqual(outwardCommands("git push origin x   # after a yes"), [
			"git push origin x",
		]);
	});
});

describe("shipped prompts: procedures that need a yes", () => {
	/** Asserts that the texts appear in this order. */
	function inOrder(text, ...parts) {
		let at = -1;
		for (const part of parts) {
			const next = text.indexOf(part, at + 1);
			assert.ok(next > at, `missing or out of order: ${part}`);
			at = next;
		}
	}
	const GRANTED =
		'"Authorization: granted by the user at the ship gate — branch, commit, push, and open the PR."';
	const NOT_GRANTED =
		'"Authorization: NOT granted — output the exact commands only; do not run git or gh to branch, commit, push, or open a PR."';

	it("release-manager acts only on an authorization line from the user", () => {
		const text = read(join(CLAUDE, "agents", "release-manager.md"));
		assert.match(text, /the user said yes in this conversation/);
		assert.ok(text.includes(GRANTED));
		assert.match(text, /or no such line → output the exact commands only/);
		assert.doesNotMatch(text, /workflow[^.\n]{0,20}authorizes/);
	});

	for (const dir of commandDirs) {
		const name = relative(CLAUDE, dir);

		it(`${name}/hotfix.md asks before a stash, a commit and a pull request`, () => {
			const text = flat(read(join(dir, "hotfix.md")));
			inOrder(
				text,
				"Stash only after a clear yes in this conversation",
				"### 1b",
				"each need their own explicit yes in this conversation",
				"No answer means no",
				"### 6a: Commit",
				"and ask",
				"### 6c: Push the Branch",
				"and ask",
			);
			assert.doesNotMatch(text, /Stash uncommitted changes if any/);
			assert.match(text, /never force a push/);
		});

		it(`${name}/deps-update.md reports by default`, () => {
			const text = read(join(dir, "deps-update.md"));
			inOrder(
				flat(text),
				"scans, reports and stops",
				"Applying updates",
				"A forced fix",
				"Committing",
				"### Step 1: Scan",
				"stop here",
				"### Step 3: Apply Patches (only after a yes)",
				"--apply-patch",
				"ask before committing",
				"git commit",
			);
			assert.doesNotMatch(text, /auto-appl/i);
			// The forced fix is described, never part of a block to copy.
			for (const [block] of text.matchAll(/```bash\n[\s\S]*?```/g))
				assert.doesNotMatch(block, /--force/);
		});

		it(`${name}/ship.md asks before it delegates, in the words of /team`, () => {
			const ship = read(join(dir, "ship.md"));
			const team = read(join(dir, "team.md"));
			inOrder(
				ship,
				"### Step 2: Authorization",
				"the user said yes in this conversation",
				"### Step 3: Delegate to Release Manager",
				GRANTED,
				NOT_GRANTED,
				"### Step 4: Honor the Gate",
			);
			for (const line of [GRANTED, NOT_GRANTED]) assert.ok(team.includes(line));
			assert.match(team, /the user said yes in this conversation/);
			assert.doesNotMatch(ship, /workflow authorizes/);
		});

		it(`${name}/review.md asks before it posts`, () => {
			inOrder(
				read(join(dir, "review.md")),
				"**Ask before posting:**",
				"clear yes in this conversation",
				'gh api "repos/',
				"gh pr comment <num> --body-file",
			);
		});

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
	const VALUE_RULE = /kind of secret, file and line only, never the value/;

	for (const name of [
		"security-scan",
		"secret-scan",
		"audit",
		"review",
		"ship",
		"deploy",
		"health",
		"conv-commit",
		"ai-review",
	]) {
		it(`/${name} reports the place, never the value`, () => {
			for (const dir of commandDirs)
				assert.match(flat(read(join(dir, `${name}.md`))), VALUE_RULE);
		});
	}

	for (const name of [
		"security-scanner",
		"auditor",
		"release-manager",
		"debt-collector",
		"pr-ghostwriter",
	]) {
		it(`agent ${name} reports the place, never the value`, () => {
			assert.match(
				flat(read(join(CLAUDE, "agents", `${name}.md`))),
				VALUE_RULE,
			);
		});
	}

	it("the rule covers log files, comments and summaries", () => {
		for (const dir of commandDirs) {
			for (const name of ["security-scan", "secret-scan"])
				assert.match(
					flat(read(join(dir, `${name}.md`))),
					/log files, notes, commit messages and pull request comments/,
				);
			assert.match(flat(read(join(dir, "audit.md"))), /and log files/);
			assert.match(
				flat(read(join(dir, "review.md"))),
				/the inline comments, the summary comment, notes and log files/,
			);
		}
		assert.match(
			flat(read(join(CLAUDE, "agents", "security-scanner.md"))),
			/the table above and knowledge-base nominations/,
		);
	});

	it("commands that handle credentials name them, never print them", () => {
		for (const dir of commandDirs) {
			const text = (name) => flat(read(join(dir, `${name}.md`)));
			assert.match(text("env-check"), /names only, never the value/);
			assert.match(text("handoff"), /names only, never the values/);
			assert.match(text("api-test"), /Never write the value of a token/);
			assert.match(text("wp"), /never repeat it in output/);
			assert.match(text("mobile"), /Never print signing keys/);
			assert.match(text("hotfix"), /Never copy such a value into a commit/);
		}
	});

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
