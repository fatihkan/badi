import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import {
	applyIgnore,
	computeExitCode,
	dedupFindings,
	groupBySeverity,
	maskSecret,
	parseArgs,
	scanContent,
} from "../lib/commands/secret-scan.js";
import { PATTERNS } from "../lib/data/secret-patterns.js";

const BIN = join(import.meta.dirname, "..", "bin", "badi.js");
// Outside the repository: another test scans the repository itself.
const SANDBOX = mkdtempSync(join(tmpdir(), "badi-secrets-"));
const TMP = join(SANDBOX, "project");
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

// spawnSync returns the exit code without throwing — required to verify
// the K1 fix (JSON mode must return non-zero on critical findings).
const runRaw = (cwd, ...args) =>
	spawnSync("node", [BIN, "secret-scan", ...args], {
		encoding: "utf-8",
		timeout: 15000,
		cwd,
	});
const _runOk = (cwd, ...args) =>
	execFileSync("node", [BIN, "secret-scan", ...args], {
		encoding: "utf-8",
		timeout: 15000,
		cwd,
	});

// Concatenate the literal secret patterns at runtime (to avoid the
// false-positive filter). One canonical secret per PATTERNS entry.
const SAMPLES = {
	"aws-access-key": "AK" + "IA" + "Z3YXK4R7Q2P5WVTM",
	"aws-secret": `AWS_SECRET_ACCESS_KEY = "${"a".repeat(35)}9X8Y/Z+1"`,
	"gcp-key": "AIza" + "Sy" + "C-1234567890_abcdef-1234567890_aBcDe",
	"github-pat": "ghp_" + "A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7R8",
	"github-pat-fine": `github_pat_11AAAAAAA0${"B".repeat(30)}${"C".repeat(40)}DD`,
	"slack-token": "xoxb-" + "1234567890-1234567890-AbCdEfGhIjKlMnOp",
	"stripe-key": "sk_live_" + "A1B2C3D4E5F6G7H8I9J0K1L2",
	"openai-key": "sk-" + "Oa1b2c3d4e5f6g7h8i9j0",
	"anthropic-key":
		"sk-ant-" + "api03-" + "abcdefghijklmnopqrstuvwxyz1234567890ABCD",
	"npm-token": "npm_" + "A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7R8",
	sendgrid:
		"SG." +
		"abcdefghij0123456789" +
		"." +
		"abcdefghij0123456789abcdefghij012345",
	twilio: "SK" + "0123456789abcdef0123456789abcdef",
	// All samples are produced via concat at runtime so that the source file
	// does not return the fixtures as findings when `badi secret-scan` is run
	// against itself (O2 fix).
	"private-key": "-----" + "BEGIN" + " RSA PRIVATE KEY" + "-----",
	jwt:
		"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" +
		".eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ" +
		".SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
	"mongodb-uri": "mongo" + "db://admin:RealPasswordValue@db.internal:27017/app",
	"postgres-uri": "postgres" + "://app:RealPasswordValue@db.internal:5432/db",
	"generic-secret": `apiKey: "${"Z".repeat(28)}Yy"`,
};

function cleanTmp() {
	if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
	mkdirSync(TMP, { recursive: true });
}

describe("secret-scan: pure helpers", () => {
	it("maskSecret stars out short values", () => {
		assert.equal(maskSecret("abc"), "***");
		assert.equal(maskSecret("12345678"), "********");
		assert.equal(maskSecret("123456789abcdef"), "*".repeat(15));
	});

	it("maskSecret shows only the start of long values", () => {
		assert.equal(maskSecret("1234567890abcdef"), "1234...");
	});

	it("scanContent only fires with the context filter when it matches", () => {
		const findings = scanContent(
			'const x = "AKIA' + "Z3YXK4R7Q2P5WVTM" + '";',
			"f.js",
			PATTERNS,
		);
		assert.equal(findings.length, 1);
		assert.equal(findings[0].patternId, "aws-access-key");
	});

	it("scanContent false-positive filter blocks the 'example' phrase", () => {
		const findings = scanContent(
			"const example = 'AKIAEXAMPLEKEY00000';",
			"f.js",
			PATTERNS,
		);
		assert.equal(findings.length, 0);
	});

	it("dedupFindings deduplicates the same raw match in the same file", () => {
		const f = {
			file: "a.js",
			line: 1,
			pattern: "AWS",
			patternId: "aws-access-key",
			severity: "CRITICAL",
			rawMatch: "X",
			masked: "X",
		};
		assert.equal(dedupFindings([f, f]).length, 1);
	});

	it("dedupFindings does not collide for the same masked BUT different raw match (K2)", () => {
		const a = {
			file: "a.js",
			line: 1,
			pattern: "OpenAI",
			patternId: "openai-key",
			severity: "CRITICAL",
			rawMatch: "sk-AAAA111BBBB",
			masked: "sk-A...BBBB",
		};
		const b = { ...a, rawMatch: "sk-AAAA222BBBB" };
		assert.equal(dedupFindings([a, b]).length, 2);
	});

	it("dedupFindings keeps both for the same raw match in different files", () => {
		const a = {
			file: "a.js",
			line: 1,
			pattern: "OpenAI",
			patternId: "openai-key",
			severity: "CRITICAL",
			rawMatch: "sk-XYZ",
			masked: "x",
		};
		const b = { ...a, file: "b.js" };
		assert.equal(dedupFindings([a, b]).length, 2);
	});

	it("applyIgnore filters pattern-ids", () => {
		const findings = [
			{ patternId: "jwt", severity: "MEDIUM" },
			{ patternId: "aws-access-key", severity: "CRITICAL" },
		];
		const filtered = applyIgnore(findings, new Set(["jwt"]));
		assert.equal(filtered.length, 1);
		assert.equal(filtered[0].patternId, "aws-access-key");
	});

	it("groupBySeverity lists every severity", () => {
		const g = groupBySeverity([
			{ severity: "CRITICAL" },
			{ severity: "HIGH" },
			{ severity: "HIGH" },
		]);
		assert.equal(g.CRITICAL.length, 1);
		assert.equal(g.HIGH.length, 2);
		assert.equal(g.MEDIUM.length, 0);
	});

	it("computeExitCode critical (default): CRITICAL -> 1", () => {
		assert.equal(computeExitCode([{ severity: "CRITICAL" }], "critical"), 1);
		assert.equal(computeExitCode([{ severity: "MEDIUM" }], "critical"), 0);
		assert.equal(computeExitCode([], "critical"), 0);
	});

	it("computeExitCode strict: any finding -> 1", () => {
		assert.equal(computeExitCode([{ severity: "LOW" }], "strict"), 1);
		assert.equal(computeExitCode([], "strict"), 0);
	});

	it("computeExitCode never: always 0", () => {
		assert.equal(computeExitCode([{ severity: "CRITICAL" }], "never"), 0);
	});

	it("parseArgs assigns the defaults", () => {
		const f = parseArgs([]);
		assert.equal(f.scanGit, false);
		assert.equal(f.jsonOutput, false);
		assert.equal(f.exitMode, "critical");
		assert.equal(f.maxCommits, 100);
	});

	it("parseArgs passes through --exit-code strict|never", () => {
		assert.equal(parseArgs(["--exit-code", "strict"]).exitMode, "strict");
		assert.equal(parseArgs(["--exit-code", "never"]).exitMode, "never");
	});

	it("parseArgs ignores an invalid --exit-code mode", () => {
		assert.equal(parseArgs(["--exit-code", "bogus"]).exitMode, "critical");
	});

	it("parseArgs validates --max-commits / --max-files as numeric", () => {
		const f = parseArgs(["--max-commits", "50", "--max-files", "1000"]);
		assert.equal(f.maxCommits, 50);
		assert.equal(f.maxFiles, 1000);
	});

	it("parseArgs puts comma-separated --ignore ids into a Set", () => {
		const f = parseArgs(["--ignore", "jwt,github-pat"]);
		assert.ok(f.ignore.has("jwt"));
		assert.ok(f.ignore.has("github-pat"));
	});

	it("PATTERNS matches a canonical AWS Access Key SAMPLE", () => {
		const findings = scanContent(SAMPLES["aws-access-key"], "f.js", PATTERNS);
		assert.ok(findings.some((f) => f.patternId === "aws-access-key"));
	});
});

describe("secret-scan: CLI end-to-end", () => {
	beforeEach(cleanTmp);
	afterEach(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
	});

	it("shows help", () => {
		const out = execFileSync("node", [BIN, "secret-scan", "--help"], {
			encoding: "utf-8",
		});
		assert.ok(out.includes("Secret"));
		assert.ok(out.includes("--exit-code"));
		assert.ok(out.includes("Exit codes"));
	});

	it("finds nothing in a clean project, exit 0", () => {
		writeFileSync(join(TMP, "index.js"), "const x = 'hello world';");
		const r = runRaw(TMP);
		assert.equal(r.status, 0);
		assert.ok(r.stdout.includes("No secrets detected"));
	});

	it("AWS key in text mode exit 1", () => {
		writeFileSync(
			join(TMP, "leak.js"),
			`const key = "${SAMPLES["aws-access-key"]}";`,
		);
		const r = runRaw(TMP);
		assert.equal(r.status, 1);
		assert.ok(r.stdout.includes("CRITICAL"));
	});

	it("K1 fix: JSON mode returns exit 1 on a CRITICAL finding", () => {
		writeFileSync(
			join(TMP, "leak.js"),
			`const key = "${SAMPLES["aws-access-key"]}";`,
		);
		const r = runRaw(TMP, "--format", "json");
		assert.equal(r.status, 1, "JSON mode should exit 1 on a critical finding");
		const parsed = JSON.parse(r.stdout);
		assert.ok(parsed.findings.length >= 1);
	});

	it("--exit-code never returns 0 even with a CRITICAL", () => {
		writeFileSync(
			join(TMP, "leak.js"),
			`const key = "${SAMPLES["aws-access-key"]}";`,
		);
		const r = runRaw(TMP, "--exit-code", "never");
		assert.equal(r.status, 0);
	});

	it("--exit-code strict exit 1 on a MEDIUM finding", () => {
		writeFileSync(join(TMP, "leak.js"), `const t = "${SAMPLES.jwt}";`);
		const r = runRaw(TMP, "--exit-code", "strict");
		assert.equal(r.status, 1);
	});

	it("JSON output is parseable + has a scanned.symlinksSkipped field", () => {
		writeFileSync(join(TMP, "ok.js"), "var a = 1;");
		const r = runRaw(TMP, "--format", "json");
		assert.equal(r.status, 0);
		const parsed = JSON.parse(r.stdout);
		assert.ok(Array.isArray(parsed.findings));
		assert.equal(parsed.scanned.symlinksSkipped, 0);
	});

	it("exit 0 when --ignore patternId ignores a CRITICAL", () => {
		writeFileSync(
			join(TMP, "leak.js"),
			`const key = "${SAMPLES["aws-access-key"]}";`,
		);
		const r = runRaw(TMP, "--ignore", "aws-access-key");
		assert.equal(r.status, 0);
	});

	it(".secretignore file ignores pattern-ids", () => {
		writeFileSync(
			join(TMP, "leak.js"),
			`const key = "${SAMPLES["aws-access-key"]}";`,
		);
		writeFileSync(join(TMP, ".secretignore"), "# yorum\naws-access-key\n");
		const r = runRaw(TMP);
		assert.equal(r.status, 0);
	});

	it("Y1 fix: symlinks are skipped (cycle protection)", {
		skip: process.platform === "win32",
	}, () => {
		writeFileSync(join(TMP, "real.js"), "var a = 1;");
		try {
			symlinkSync("./nonexistent", join(TMP, "broken-link"));
			symlinkSync(".", join(TMP, "cycle-link"));
		} catch (e) {
			// Some filesystems do not support symlinks (windows wsl bridge etc.) — skip
			if (e.code === "EPERM") return;
			throw e;
		}
		const r = runRaw(TMP, "--format", "json");
		assert.equal(r.status, 0);
		const parsed = JSON.parse(r.stdout);
		assert.ok(parsed.scanned.symlinksSkipped >= 1);
	});

	it("K2 fix: 2 different OpenAI keys in the same file (same prefix/suffix) yield 2 findings", () => {
		// Two real-format OpenAI keys, sharing the first 4 + last 4 but with a
		// different body. Since rawMatch differs, dedup cannot collapse them.
		writeFileSync(
			join(TMP, "two.js"),
			'const a = "sk-AAAA' +
				"1".repeat(20) +
				'BBBB";\n' +
				'const b = "sk-AAAA' +
				"2".repeat(20) +
				'BBBB";',
		);
		const r = runRaw(TMP, "--format", "json");
		const parsed = JSON.parse(r.stdout);
		const openaiHits = parsed.findings.filter(
			(f) => f.patternId === "openai-key",
		);
		assert.ok(
			openaiHits.length >= 2,
			`K2: expected 2 findings, got ${openaiHits.length}`,
		);
	});

	it("Y2 fix: 40-char hex (SHA-1) inside a comment does not raise a LOW warning", () => {
		// The old github-classic pattern produced false positives; in the new
		// version the pattern was removed, so hex should no longer match.
		writeFileSync(
			join(TMP, "sha.js"),
			"// github.com commit b02a44c8d3f0e9c01a4f2b6e7d8c9f0e1a2b3c4d ref\n",
		);
		const r = runRaw(TMP, "--format", "json");
		assert.equal(r.status, 0);
		const parsed = JSON.parse(r.stdout);
		assert.equal(parsed.findings.length, 0);
	});

	it("stops early when the --max-files limit is exceeded", () => {
		for (let i = 0; i < 5; i++) {
			writeFileSync(join(TMP, `f${i}.js`), "var a = 1;");
		}
		const r = runRaw(TMP, "--max-files", "2", "--format", "json");
		assert.equal(r.status, 0);
		const parsed = JSON.parse(r.stdout);
		assert.ok(parsed.scanned.files <= 2);
	});

	it("Anthropic key fires only on the 'Anthropic Key' pattern (no OpenAI overlap)", () => {
		writeFileSync(
			join(TMP, "anth.js"),
			`const k = "${SAMPLES["anthropic-key"]}";`,
		);
		const r = runRaw(TMP, "--format", "json");
		const parsed = JSON.parse(r.stdout);
		const ids = new Set(parsed.findings.map((f) => f.patternId));
		assert.ok(ids.has("anthropic-key"));
		assert.ok(
			!ids.has("openai-key"),
			"OpenAI pattern should not match the Anthropic key",
		);
	});
});

describe("secret-scan: pattern coverage", () => {
	beforeEach(cleanTmp);
	afterEach(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
	});

	// For each PATTERNS entry, write its canonical SAMPLE into a planted file
	// and verify scanContent matches it. Unit test without touching the CLI.
	for (const p of PATTERNS) {
		if (!SAMPLES[p.id]) continue;
		it(`${p.id} pattern matches the canonical SAMPLE`, () => {
			const sample = SAMPLES[p.id];
			// the private-key sample matches directly without any context.
			const content = `// test fixture\nconst k = "${sample}";\n`;
			const findings = scanContent(content, "fixture.js", PATTERNS);
			assert.ok(
				findings.some((f) => f.patternId === p.id),
				`${p.id} should match inside the canonical SAMPLE; found: ${findings
					.map((f) => f.patternId)
					.join(",")}`,
			);
		});
	}
});

describe("secret-scan: --git history", () => {
	beforeEach(cleanTmp);
	afterEach(() => {
		if (existsSync(TMP)) rmSync(TMP, { recursive: true, force: true });
	});

	it("catches an AWS key deleted in git history + JSON exit 1", () => {
		execFileSync("git", ["-C", TMP, "init", "-q"], { encoding: "utf-8" });
		execFileSync("git", ["-C", TMP, "config", "user.email", "t@t"]);
		execFileSync("git", ["-C", TMP, "config", "user.name", "t"]);
		const secretFile = join(TMP, "intro.js");
		writeFileSync(secretFile, `const k = "${SAMPLES["aws-access-key"]}";\n`);
		execFileSync("git", ["-C", TMP, "add", "intro.js"]);
		execFileSync("git", ["-C", TMP, "commit", "-q", "-m", "intro"]);
		writeFileSync(secretFile, "const k = 'PLACEHOLDER';\n");
		execFileSync("git", ["-C", TMP, "add", "intro.js"]);
		execFileSync("git", ["-C", TMP, "commit", "-q", "-m", "remove"]);

		// Working tree: clean
		const wt = runRaw(TMP, "--format", "json");
		assert.equal(wt.status, 0);

		// --git: should catch it in history + exit 1 (extra K1 case)
		const gh = runRaw(TMP, "--git", "--format", "json");
		assert.equal(gh.status, 1, "exit 1 on a CRITICAL finding in git history");
		const parsed = JSON.parse(gh.stdout);
		assert.ok(parsed.findings.some((f) => f.patternId === "aws-access-key"));
	});

	it("the --max-commits limit is applied + truncated flag", () => {
		execFileSync("git", ["-C", TMP, "init", "-q"], { encoding: "utf-8" });
		execFileSync("git", ["-C", TMP, "config", "user.email", "t@t"]);
		execFileSync("git", ["-C", TMP, "config", "user.name", "t"]);
		for (let i = 0; i < 4; i++) {
			writeFileSync(join(TMP, `f${i}.txt`), `noop${i}`);
			execFileSync("git", ["-C", TMP, "add", "."]);
			execFileSync("git", ["-C", TMP, "commit", "-q", "-m", `c${i}`]);
		}
		const r = runRaw(TMP, "--git", "--max-commits", "2", "--format", "json");
		assert.equal(r.status, 0);
		const parsed = JSON.parse(r.stdout);
		assert.equal(parsed.scanned.commits, 2);
		assert.equal(parsed.scanned.truncated, true);
		assert.equal(parsed.scanned.totalCommits, 4);
	});
});

describe("secret-scan: scope", () => {
	beforeEach(cleanTmp);
	const leak = (rel) => {
		const file = join(TMP, rel);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `{"value": "${SAMPLES["aws-access-key"]}"}\n`);
	};
	const scan = () => {
		const r = runRaw(TMP, "--format", "json");
		const parsed = JSON.parse(r.stdout);
		return {
			status: r.status,
			files: parsed.findings.map((f) => f.file.split("\\").join("/")).sort(),
			skipped: parsed.scanned.skipped,
		};
	};

	for (const rel of [
		".mcp.json",
		".npmrc",
		".netrc",
		".git-credentials",
		".claude/settings.json",
		".claude/settings.local.json",
		".claude/agents/mine.md",
		".claude/commands/mine.md",
		".claude/skills/mine/SKILL.md",
		"packages/app/.claude/settings.json",
	]) {
		it(`reports a key in ${rel}`, () => {
			leak(rel);
			const r = scan();
			assert.equal(r.status, 1);
			assert.deepEqual(r.files, [rel]);
		});
	}

	it("says what it skipped, in text and JSON", () => {
		const dirs = ["logs", "backups", "skills-vault", "commands-vault"];
		for (const dir of dirs) leak(`.claude/${dir}/x.md`);
		leak("node_modules/x/index.js");
		writeFileSync(join(TMP, "photo.png"), "");
		const r = scan();
		assert.equal(r.status, 0);
		assert.deepEqual(r.files, []);
		assert.equal(r.skipped.directories.length, 5);
		assert.equal(r.skipped.otherTypes, 1);
		const lines = runRaw(TMP).stdout.split("\n");
		const notes = lines.filter((line) => line.startsWith("Not scanned:"));
		assert.equal(notes.length, 1);
		for (const dir of dirs) assert.ok(notes[0].includes(dir), dir);
		assert.match(notes[0], /node_modules/);
	});

	// Files badi ships, as a project has them after init and skills add.
	const SHIPPED = [
		["commands", "env-check.md"],
		["skills", "security-check/sc-secrets/SKILL.md"],
		["skills", "security-check/sc-lang-typescript/SKILL.md"],
	];
	const shippedText = (kind, rel) =>
		readFileSync(
			join(import.meta.dirname, "..", ".claude", `${kind}-vault`, rel),
			"utf-8",
		);
	const install = (kind, rel, text) => {
		const file = join(TMP, ".claude", kind, rel);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
		return `.claude/${kind}/${rel}`;
	};

	it("the examples in shipped commands and skills stay quiet", () => {
		for (const [kind, rel] of SHIPPED) {
			const text = shippedText(kind, rel);
			// The scan does look at them: under another name they are reported.
			assert.ok(scanContent(text, rel, PATTERNS).length > 0, rel);
			for (const copy of [
				text,
				// an older version: other text around the examples
				`# Older title\n\nA paragraph that is gone now.\n${text.slice(text.indexOf("\n"))}`,
				text.replace(/\r?\n/g, "\r\n"),
			]) {
				install(kind, rel, copy);
				const r = scan();
				assert.deepEqual(r.files, [], rel);
				assert.equal(r.status, 0);
			}
		}
		assert.match(runRaw(TMP).stdout, /example values left out/);
	});

	it("a key added to a shipped command or skill is reported", () => {
		for (const [kind, rel] of SHIPPED) {
			cleanTmp();
			const text = shippedText(kind, rel);
			const path = install(
				kind,
				rel,
				`${text}\nkey: ${SAMPLES["aws-access-key"]}\n`,
			);
			const r = scan();
			assert.deepEqual(r.files, [path]);
			assert.equal(r.status, 1);
		}
	});

	it("a private key is reported although an example starts the same way", () => {
		const [kind, rel] = SHIPPED[1];
		const text = shippedText(kind, rel);
		assert.ok(text.includes(SAMPLES["private-key"]));
		const added = `${SAMPLES["private-key"]}\n${"A".repeat(64)}\n`;
		for (const [copy, line] of [
			[added + text, 1],
			[`${text}\n${added}`, text.split("\n").length + 1],
		]) {
			install(kind, rel, copy);
			const { findings } = JSON.parse(runRaw(TMP, "--format", "json").stdout);
			assert.deepEqual(
				findings.map((f) => [f.patternId, f.line]),
				[["private-key", line]],
			);
		}
	});

	it("a shipped example in another file is reported", () => {
		install("commands", "mine.md", shippedText("commands", "env-check.md"));
		assert.equal(scan().status, 1);
	});

	it("a logs directory outside .claude is scanned", () => {
		leak("logs/x.md");
		assert.deepEqual(scan().files, ["logs/x.md"]);
	});

	it("says when the file limit cut the scan short", () => {
		for (const name of ["a.js", "b.js"]) writeFileSync(join(TMP, name), "");
		assert.match(runRaw(TMP, "--max-files", "1").stdout, /--max-files limit/);
		assert.doesNotMatch(runRaw(TMP, "--max-files", "2").stdout, /Not scanned/);
	});

	it("--help names the scope", () => {
		const out = runRaw(TMP, "--help").stdout;
		const scope = out.slice(out.indexOf("Scope:"));
		for (const name of [".mcp.json", ".npmrc", "settings", "logs", "backups"])
			assert.ok(scope.includes(name), name);
	});
});
