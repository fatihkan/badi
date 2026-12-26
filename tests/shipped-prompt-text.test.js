// Text of the shipped prompts and watcher templates: commands that exist,
// Markdown that renders, English output, and no task an agent cannot do.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const CLAUDE = join(ROOT, ".claude");
const TEMPLATES = ["project-health", "deploy-watchdog"];

const read = (file) => readFileSync(file, "utf-8").replace(/\r\n/g, "\n");
const rel = (file) => relative(ROOT, file).replaceAll("\\", "/");

const files = ["agents", "commands", "commands-vault", "skills-vault"]
	.flatMap((dir) =>
		readdirSync(join(CLAUDE, dir), { recursive: true })
			.filter((name) => name.endsWith(".md"))
			.map((name) => join(CLAUDE, dir, name)),
	)
	.concat(TEMPLATES.map((name) => join(CLAUDE, "watchers", `${name}.md`)));

function badi(cwd, ...args) {
	const res = spawnSync(
		process.execPath,
		[join(ROOT, "bin", "badi.js"), ...args],
		{
			cwd,
			encoding: "utf-8",
			timeout: 60000,
			env: {
				...process.env,
				HOME: cwd,
				USERPROFILE: cwd,
				BADI_STATE_HOME: join(cwd, "state"),
				BADI_PREFS_HOME: cwd,
				BADI_NO_UPDATE_NOTIFIER: "1",
				BADI_TELEMETRY: "off",
				FORCE_COLOR: "0",
			},
		},
	);
	assert.equal(res.status, 0, res.stderr);
	return res.stdout;
}

function inTempDir(fn) {
	const dir = mkdtempSync(join(tmpdir(), "badi-prompt-text-"));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("shipped prompt text", () => {
	it("names only badi commands that exist", () => {
		const help = inTempDir((dir) => badi(dir, "--help"));
		const known = new Set(
			[...help.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((m) => m[1]),
		);
		assert.ok(known.has("design") && known.has("secret-scan"));
		const unknown = files.flatMap((file) =>
			[...read(file).matchAll(/(?:`|^)badi ([a-z][a-z0-9-]*)/gm)]
				.filter(([, name]) => !known.has(name))
				.map(([, name]) => `${rel(file)}: badi ${name}`),
		);
		assert.deepEqual(unknown, []);
	});

	it("the design-tokens skill suggests design init without unknown options", () => {
		const text = read(join(CLAUDE, "skills-vault/design-tokens/SKILL.md"));
		assert.match(text, /suggest running `badi design init` to capture/);
	});

	it("has no escaped code fences", () => {
		const found = files.filter((file) => /^\s*\\`\\`\\`/m.test(read(file)));
		assert.deepEqual(found.map(rel), []);
	});

	for (const name of TEMPLATES) {
		it(`agent create --template ${name} writes plain Markdown`, () => {
			const out = inTempDir((dir) =>
				badi(dir, "agent", "create", name, "--template", name, "--dry-run"),
			);
			assert.match(out, /^```bash$/m);
			assert.doesNotMatch(out, /\\`/);
		});
	}

	it("is English apart from quoted interface labels and trigger phrases", () => {
		// The content skill drives an interface in another language.
		const quoted = [
			/"LinkedIn'e post yayınl"|"LinkedIn içerik oluştur"/g,
			/["`](?:Yayınla|Paylaş|Gönder|Gönderi oluşturun|Bilgisayardan yükle)["`]/g,
		];
		const found = files.flatMap((file) =>
			read(file)
				.split("\n")
				.filter((line) => {
					const rest = quoted.reduce((s, re) => s.replace(re, ""), line);
					return /[ğĞışİŞ]|\b(?:HAZIR|BULUNAMADI|karakter|Metin:|Resim:)/.test(
						rest,
					);
				})
				.map((line) => `${rel(file)}: ${line.trim()}`),
		);
		assert.deepEqual(found, []);
		assert.doesNotMatch(
			read(join(ROOT, "dist/README.md")),
			/[ğĞışİŞ]|\b(?:Kurulum|Sonra|ekle)\b/,
		);
	});

	it("security-scanner returns its report instead of writing a file", () => {
		const text = read(join(CLAUDE, "agents/security-scanner.md"));
		assert.match(text, /returns the full report to the caller/);
		assert.doesNotMatch(text, /Writes results to|\.claude\/logs/);
	});

	it("api-test says which values the CLI hides", () => {
		// The behaviour itself is tested in cli.dev.test.js.
		for (const dir of ["commands", "commands-vault"]) {
			const text = read(join(CLAUDE, dir, "api-test.md")).replace(/\s+/g, " ");
			assert.match(
				text,
				/hides the values of request headers that can carry credentials and of `Set-Cookie`/,
			);
			assert.match(text, /hides a user name and password typed into the URL/);
			assert.doesNotMatch(text, /prints request headers|prints the URL/);
		}
	});

	it("project-health says that its test check needs a test script", () => {
		const text = read(join(CLAUDE, "watchers/project-health.md"));
		assert.match(text, /without a test\s+script npm ends with an error/);
		assert.doesNotMatch(text, /assumes exit 0/);
	});

	it("skills do not point into the badi package", () => {
		const text = read(join(CLAUDE, "skills-vault/design-tokens/SKILL.md"));
		assert.match(text, /`badi design --help`/);
		assert.doesNotMatch(text, /lib\/commands/);
	});
});
