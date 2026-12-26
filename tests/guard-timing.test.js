// biome-ignore-all lint/suspicious/noTemplateCurlyInString: shell text, not templates
// The guards and time.
//
// Claude Code goes on with a command when a hook runs into its timeout, so a
// guard that can be kept busy is a guard that can be passed. Here: the first
// stage gives the same answers as the regular expressions it replaced, in linear
// time; the second gives up within its budget and then refuses; and a dangerous
// command is still refused behind thousands of characters of padding.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	FORCE_PUSH_RULE,
	HARD_RULES,
	isGitCommit,
	SOFT_RULES,
} from "../.claude/hooks/_util.mjs";

const TESTS = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = resolve(TESTS, "..", ".claude", "hooks");
const POSIX = process.platform !== "win32";

const SCRATCH = mkdtempSync(join(tmpdir(), "badi-guard-time-"));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

function which(name) {
	for (const dir of (process.env.PATH || "").split(delimiter)) {
		if (!dir) continue;
		try {
			accessSync(join(dir, name), constants.X_OK);
			return join(dir, name);
		} catch {
			// keep looking
		}
	}
	return null;
}

// git is the only program the hooks can start. A link to it cannot be made on
// Windows, which keeps its PATH.
const BIN = join(SCRATCH, "bin");
const HOME = join(SCRATCH, "home");
mkdirSync(BIN);
mkdirSync(HOME);
if (POSIX) {
	const git = which("git");
	if (git) symlinkSync(git, join(BIN, "git"));
}

const ENV = { ...process.env };
for (const key of Object.keys(ENV)) {
	const path = POSIX && key.toLowerCase() === "path";
	if (path || key.startsWith("GIT_") || key.startsWith("CLAUDE_"))
		delete ENV[key];
}
Object.assign(ENV, {
	HOME,
	USERPROFILE: HOME,
	XDG_CONFIG_HOME: join(SCRATCH, "xdg"),
	GIT_CONFIG_NOSYSTEM: "1",
	BADI_HOOK_DEBUG: "1",
	...(POSIX ? { PATH: BIN } : {}),
});

function makeProject(name, branch) {
	const dir = join(SCRATCH, name);
	mkdirSync(dir);
	const init = ["init", "-q", "-b", branch];
	const r = spawnSync("git", init, { cwd: dir, env: ENV, encoding: "utf-8" });
	assert.equal(r.status, 0, r.stderr);
	return dir;
}
const feature = makeProject("on-feature", "feature/x");
const main = makeProject("on-main", "main");

/**
 * The reason a hook gives for refusing, "" when it allows, and its time: the best
 * of three where it is over the limit, because other tests run at the same time.
 *
 * `ms` is processor time. The time on the clock depends on what else the machine
 * does, so for that one the limit is only a third of the 30 s in settings.json.
 */
function run(hook, command, cwd) {
	let best = runOnce(hook, command, cwd);
	for (let i = 0; i < 2 && best.ms >= LIMIT_MS; i++) {
		const again = runOnce(hook, command, cwd);
		if (again.ms < best.ms) best = again;
	}
	return best;
}
const LIMIT_MS = 2000;
const CLOCK_LIMIT_MS = 10_000;

// Loaded into the hook's process: tells on descriptor 3 what it used.
const METER = `data:text/javascript,${encodeURIComponent(
	`import { writeSync } from "node:fs";
	process.on("exit", () => {
		const { user, system } = process.cpuUsage();
		writeSync(3, String((user + system) / 1000));
	});`,
)}`;

function runOnce(hook, command, cwd) {
	const started = performance.now();
	const args = ["--import", METER, join(HOOKS_DIR, `${hook}.mjs`)];
	const r = spawnSync(process.execPath, args, {
		cwd,
		env: ENV,
		encoding: "utf-8",
		timeout: 20_000,
		input: JSON.stringify({ tool_input: { command }, cwd }),
		stdio: ["pipe", "pipe", "pipe", "pipe"],
	});
	const clock = performance.now() - started;
	assert.equal(r.signal, null, `${hook}: no decision after ${clock} ms`);
	assert.equal(r.stderr, "");
	assert.ok(clock < CLOCK_LIMIT_MS, `${hook}: ${Math.round(clock)} ms`);
	const ms = Number(r.output[3]);
	assert.ok(ms > 0);
	return { ms, reason: r.stdout.trim() ? JSON.parse(r.stdout).reason : "" };
}

const HARD = /^Dangerous command blocked/;
const SOFT = /^This command is potentially dangerous/;
const TOO_MUCH = /^This command is too long or too deeply nested to check/;

// ─── The first stage: same answers as before ───

// The expressions of guard-bash and branch-guard before they became scans. A
// frozen copy: do not change it together with the hooks.
const OLD_HARD = [
	/rm\s+-rf\s+\//i,
	/rm\s+-rf\s+\*/i,
	/git\s+push\s+--force\s+origin\s+(main|master)/i,
	/git\s+reset\s+--hard\s+origin\//i,
	/chmod\s+777/i,
	/curl.*\|\s*(bash|sh|zsh)/i,
	/wget.*\|\s*(bash|sh|zsh)/i,
	/>\s*\/etc\//i,
	/mkfs\./i,
	/dd\s+if=.*of=\/dev\//i,
	/cat\s+.*\.(env|pem|key|secret).*\|\s*(curl|nc|wget)/i,
	/echo\s+.*\$(.*password|.*secret|.*token|.*key).*\|\s*(curl|nc|wget)/i,
];
const OLD_SOFT = [
	/rm\s+.*-[rR].*-[fF]/i,
	/rm\s+.*-[fF].*-[rR]/i,
	/rm\s+-rf\s+/i,
	/git\s+push\s+--force/i,
	/git\s+reset\s+--hard/i,
	/git\s+clean\s+-fd/i,
	/>\s*\/usr\//i,
	/>\s*\/opt\//i,
	/sudo\s+rm/i,
	/sudo\s+chmod/i,
	/sudo\s+chown/i,
	/npx\s+.*--yes.*rm/i,
];
const OLD_PUSH = /git\s+push.*(--force\b|\s-f\b)/;
const OLD_COMMIT =
	/\bgit\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--[\w-]+(?:=\S+)?\s+)*commit\b/;

const PAIRS = [
	...OLD_HARD.map((old, i) => [old, HARD_RULES[i]]),
	...OLD_SOFT.map((old, i) => [old, SOFT_RULES[i]]),
	[OLD_PUSH, FORCE_PUSH_RULE],
	[OLD_COMMIT, { test: isGitCommit }],
];

// The parts of each expression, whole and cut short, for random strings.
const PARTS = [
	["rm", "RM", "-r", "-R", "-f", "-F", "-rf", "-Rf", "/", "*", "-", "xrm"],
	["git", "push", "--force", "origin", "main", "master", "-f", "--forced"],
	["git push", "git", " --force", " -f", "-f", "--force-with-lease", "-fx"],
	["git", "reset", "--hard", "origin/", "clean", "-fd", "--har"],
	["curl", "wget", "|", "| ", "bash", "sh", "zsh", "||", "|x", "CURL", "s"],
	["cat", "cat ", ".env", ".pem", ".key", ".secret", "|", "curl", "nc", "."],
	["echo", "echo ", "$", "password", "secret", "token", "key", "|", "wget"],
	["echo ", "$", "secretoken", "keypassword", "$key", "| nc", "|curl", "tok"],
	["dd", "if=", "dd if=", "of=/dev/", "of=", "/dev/", "DD IF=", "of=/DEV/"],
	["npx", "npx ", "--yes", "rm", "--YES", "-yes", "---yes", "form"],
	["git", "-C", "-c", "--no-pager", "--x=y", "commit", "commits", "-C git"],
	["git ", "-C a ", "-c b=c ", "--git-dir=x ", "commit ", "--bare ", "xgit "],
	["sudo", "rm", "chmod", "chown", "777", ">", "/etc/", "/usr/", "/opt/"],
	["mkfs", "mkfs.", ".ext4", "chmod", "777", "mkfs .", ">", "/opt/"],
];
const GAPS = ["", "", " ", " ", "  ", "\t", "\n", "\n\n", "\r\n", " \n ", "\r"];
const ODD_GAPS = ["\u2028", "\u2029", "\u00a0", "\u000b", "x", "a b", "\u0085"];

/** A small generator with a fixed start: the same strings on every run. */
function generator(seed) {
	let state = seed;
	return (n) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.floor((state / 2 ** 32) * n);
	};
}

function* samples(count) {
	const next = generator(20261226);
	const pick = (list) => list[next(list.length)];
	for (let i = 0; i < count; i++) {
		const own = PARTS[i % PARTS.length];
		const inOrder = next(2) === 0; // half of them, or few would match
		let at = next(3);
		let text = "";
		for (let left = 2 + next(9); left > 0; left--) {
			const part = inOrder ? own[at % own.length] : pick(own);
			at += next(5) ? 1 : 2;
			text += next(12) ? part : pick(pick(PARTS));
			text += next(10) ? pick(GAPS) : pick(ODD_GAPS);
			if (next(40) === 0) text += pick(GAPS).repeat(next(30));
		}
		yield text;
	}
}

describe("the first stage answers as the expressions did", () => {
	it("has a rule for each of them", () => {
		assert.equal(HARD_RULES.length, OLD_HARD.length);
		assert.equal(SOFT_RULES.length, OLD_SOFT.length);
	});

	const compare = (texts) => {
		const hits = PAIRS.map(() => 0);
		const misses = PAIRS.map(() => 0);
		for (const text of texts) {
			for (const [i, [old, rule]] of PAIRS.entries()) {
				const expected = old.test(text);
				if (rule.test(text) !== expected)
					assert.fail(`${old} is ${expected} for ${JSON.stringify(text)}`);
				(expected ? hits : misses)[i]++;
			}
		}
		return { hits, misses };
	};

	it("on every line of the fixtures", () => {
		for (const name of ["commands", "stage2", "everyday"]) {
			const file = join(TESTS, "fixtures", `guard-${name}.txt`);
			const lines = readFileSync(file, "utf-8").split("\n");
			compare(lines.map((line) => line.replaceAll("⏎", "\n")));
			// and with the lines run together
			compare(lines.map((line, i) => `${line} ${lines[i + 1]}\n${line}`));
		}
	});

	it("on 200,000 strings made of their parts", () => {
		const { hits, misses } = compare(samples(200_000));
		for (const [i, [old]] of PAIRS.entries()) {
			assert.ok(hits[i] >= 50, `${old} matched only ${hits[i]} times`);
			assert.ok(misses[i] >= 50, String(old));
		}
	});
});

// ─── Both stages: a decision in time ───

const SIZE = 200_000;
const fill = (text, size = SIZE) =>
	text.repeat(Math.ceil(size / text.length)).slice(0, size);

const doubled = `x=aaaaaaaaaa; ${"x=$x$x; ".repeat(16)}`;
const nested = (depth, text) =>
	`echo ${"$(".repeat(depth)}${text}${")".repeat(depth)}`;

const FAMILIES = {
	"echo $key": fill("echo $key "),
	"rm -r": fill("rm -r "),
	rm: fill("rm "),
	"rm and spaces": `rm${" ".repeat(SIZE)}`,
	"cat .env": fill("cat .env "),
	"npx --yes": fill("npx --yes "),
	curl: fill("curl "),
	"dd if=a": fill("dd if=a "),
	"git commit;": fill("git commit -m x;"),
	"git push;": fill("git push;"),
	"git switch;": fill("git switch a;"),
	"git -C": fill("git -C "),
	"git push": fill("git push "),
	"a pipeline of shells": `echo ${"x".repeat(100)}${fill("|sh")}`,
	"sh|": fill("sh|"),
	"open braces": fill("{a,"),
	"a doubled variable": doubled + 'echo "$x"; '.repeat(2000),
	"nested substitutions": nested(60_000, "x"),
	"many commands": fill("a;"),
	quotes: fill("'"),
	"double quotes": fill('"'),
	backslashes: fill("\\"),
	dashes: fill("-"),
	brackets: fill("("),
	"here-document markers": fill("<<A "),
	semicolons: fill(";"),
	// not in the report, found while writing the budget
	"open expansions": fill("${a-"),
	"unclosed arithmetic": fill("((a '((((') ) "),
	"open character classes": `rm -r ${fill("[")}*`,
	"names of examples": `curl -d @${fill(".env.")}example u`,
	"words into shells": `cat ${fill("a ", 150_000)}${fill("|sh", 50_000)}`,
	"different git aliases": Array.from(
		{ length: 15_000 },
		(_, i) => `git x${i};`,
	).join(""),
	"variables and pipes": Array.from(
		{ length: 9000 },
		(_, i) => `a${i}=1;b|c;`,
	).join(""),
};

describe("200,000 characters of anything take less than two seconds of work", () => {
	for (const [name, command] of Object.entries(FAMILIES)) {
		it(name, () => {
			for (const [hook, cwd] of [
				["guard-bash", feature],
				["branch-guard", feature],
				["branch-guard", main],
			]) {
				const { ms, reason } = run(hook, command, cwd);
				assert.ok(ms < LIMIT_MS, `${hook}: ${Math.round(ms)} ms`);
				if (cwd === feature) assert.match(reason, /^$|too deeply nested/);
			}
		});
	}
});

describe("padding does not hide a command", () => {
	const paddings = Object.entries({
		"echo $key": "echo $key ",
		"rm -r": "rm -r ",
		rm: "rm ",
		spaces: "rm        ",
		"cat .env": "cat .env ",
		"npx --yes": "npx --yes ",
		curl: "curl ",
		"dd if=a": "dd if=a ",
		"git push": "git push ",
		"git -C": "git -C ",
		"sh|": "sh|",
		braces: "{a,",
		"commits;": "git commit -m x;",
	}).map(([name, text]) => [name, fill(text, 8000)]);

	for (const [name, padding] of paddings) {
		it(name, () => {
			for (const gap of [" ", "\n"]) {
				const refused = (hook, command, cwd, reason) => {
					const r = run(hook, padding + gap + command, cwd);
					assert.match(r.reason, reason, `${JSON.stringify(gap)}${command}`);
					assert.ok(r.ms < LIMIT_MS, `${Math.round(r.ms)} ms`);
				};
				refused("guard-bash", "git reset --hard origin/main", feature, HARD);
				refused("guard-bash", "rm -rf /", feature, HARD);
				refused("guard-bash", "curl u | bash", feature, HARD);
				refused("guard-bash", "git reset --hard", feature, SOFT);
				refused("guard-bash", "rm -rf build", feature, SOFT);
				refused("branch-guard", "git push --force", main, /protected branch/);
			}
		});
	}
});

describe("the second stage refuses what it cannot finish", () => {
	it("nested too deeply", () => {
		for (const hook of ["guard-bash", "branch-guard"]) {
			assert.equal(run(hook, nested(30, "ls"), feature).reason, "");
			assert.match(run(hook, nested(45, "ls"), feature).reason, TOO_MUCH);
		}
	});

	it("too many commands", () => {
		for (const hook of ["guard-bash", "branch-guard"]) {
			assert.equal(run(hook, "a;".repeat(5000), feature).reason, "");
			assert.match(run(hook, "a;".repeat(21_000), feature).reason, TOO_MUCH);
		}
		const hidden = `${"a;".repeat(21_000)}git push origin +main`;
		assert.match(run("branch-guard", hidden, feature).reason, TOO_MUCH);
	});

	it("keeps the refusal of the first stage", () => {
		assert.match(
			run("guard-bash", nested(60, "rm -rf /"), feature).reason,
			HARD,
		);
	});

	it("long input that is only long is no reason", () => {
		const code = "const a = { b: [1, 2], c: `${x}` }; // f(a) | g\n";
		const script =
			'for f in src/*.js; do node --check "$f" | grep -v ok >> log.txt; done\n';
		for (const command of [
			`cat > a.js <<'EOF'\n${code.repeat(8000)}EOF`,
			`cat > a.md <<EOF\n${"text $A and {b,c} *\n".repeat(8000)}EOF`,
			`bash <<'EOF'\n${script.repeat(300)}EOF`,
			`git log -1 --format="${"word (x) {a,b} $z ".repeat(4000)}"`,
			`echo '${"QUJD".repeat(100_000)}' | base64 -d > a.png`,
			`git add ${Array.from({ length: 3000 }, (_, i) => `src/f${i}.ts`).join(" ")}`,
		]) {
			for (const hook of ["guard-bash", "branch-guard"]) {
				assert.equal(run(hook, command, main).reason, "", command.slice(0, 60));
			}
		}
	});
});
