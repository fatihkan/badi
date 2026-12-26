// Badi hook utility module — cross-platform replacement for bash hooks.
//
// This file lives in the hook directory as .claude/hooks/_util.mjs
// because for npm-installed users hooks sit at `<project>/.claude/hooks/X.mjs`
// and cannot reach `lib/hooks/util.js` (the package lives in node_modules).
// Kept self-contained: the './_util.mjs' import path always resolves.
//
// Zero external dependencies. Reads JSON stdin, creates log directories,
// detects the project root. All hooks share this module.

import { execFileSync, execSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	accessSync,
	closeSync,
	existsSync,
	constants as fsConstants,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/**
 * Read JSON from stdin — Claude Code hook input.
 * Returns an empty object on error; hooks must always exit 0.
 */
export async function readStdinJson() {
	let raw = "";
	for await (const chunk of process.stdin) {
		raw += chunk;
	}
	if (!raw.trim()) return {};
	try {
		return JSON.parse(raw);
	} catch {
		return {};
	}
}

/**
 * Date stamp. Format: '2026-05-10 14:30:45'
 */
export function timestamp() {
	const d = new Date();
	const pad = (n) => String(n).padStart(2, "0");
	return (
		`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
		`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
	);
}

/**
 * UTC ISO timestamp: '2026-05-10T14:30:45Z'
 */
export function isoTimestamp() {
	return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

// Module-level cache: a hook process runs once, and projectRoot does not
// change. Avoids re-spawning git across multiple logPath()/projectRoot()
// calls (review finding #3).
let _projectRootCache = null;

// A hook must not wait for a git that hangs (a dead network disk, a lock). Node
// waits for a child to end after the signal of a timeout, so it has to be one
// that the child cannot ignore. The hooks only ask git questions.
const GIT_MS = 1500;
const BRANCH_MS = 5000; // for the branch, on which a refusal depends

/** Variables that tell git to look somewhere else than in its directory. */
const GIT_PLACES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"];

/**
 * Runs git in `dir`. `text` is what it prints, "" when it fails. `silent` says
 * that it gave no answer at all: it ran out of time or was ended by a signal.
 * That is not the same as "not a repository" or "no such branch". `failed` says
 * that it did not end well. `env` changes the environment; undefined removes.
 */
function runGit(dir, args, timeout, env) {
	try {
		const text = execFileSync("git", args, {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout,
			killSignal: "SIGKILL",
			...(dir ? { cwd: dir } : {}),
			...(env ? { env: { ...process.env, ...env } } : {}),
		});
		return { text: text.trim(), silent: false, failed: false };
	} catch (e) {
		const silent = e?.code === "ETIMEDOUT" || Boolean(e?.signal);
		return { text: "", silent, failed: true };
	}
}

/**
 * Detect the project root. git rev-parse --show-toplevel; falls back to cwd, or
 * to what the disk says when git does not answer. Memoized.
 */
export function projectRoot() {
	if (_projectRootCache !== null) return _projectRootCache;
	const { text, silent } = runGit("", ["rev-parse", "--show-toplevel"], GIT_MS);
	const cwd = process.cwd();
	_projectRootCache = text || (silent && repositoryOnDisk(cwd)) || cwd;
	return _projectRootCache;
}

/** Is `dir` what git takes for a repository (`.git`, or a bare one)? */
function isGitDir(dir) {
	try {
		const head = readRegularFile(join(dir, "HEAD"), 1024)?.toString("utf-8");
		return (
			/^(ref:\s*refs\/|[0-9a-f]{40})/.test(head ?? "") &&
			statSync(join(dir, "objects")).isDirectory() &&
			statSync(join(dir, "refs")).isDirectory()
		);
	} catch {
		return false;
	}
}

/** Is there an entry with this name? Throws when that cannot be told. */
function hasEntry(path) {
	try {
		lstatSync(path);
		return true;
	} catch (e) {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return false;
		throw e;
	}
}

/**
 * Top level of the repository `dir` is in, found without git, for projectRoot()
 * when git is silent. It only decides where logs go. No refusal may depend on it:
 * git sees some layouts differently (submodules, core.worktree). The nearest
 * directory with a `.git`, or "" when there is none. Null when git may see it
 * differently: in a file or a directory that cannot be entered, and inside
 * something that has a HEAD but is not a repository to isGitDir() (the
 * administrative directory of a worktree, a HEAD that is a link).
 */
function repositoryOnDisk(dir) {
	if (GIT_PLACES.some((name) => process.env[name])) return null;
	try {
		if (!statSync(dir).isDirectory()) return null;
		accessSync(dir, fsConstants.X_OK);
		for (let at = realpathSync.native(dir); ; at = dirname(at)) {
			const git = join(at, ".git");
			if (isGitDir(git) || isGitDir(at)) return at;
			if (hasEntry(git)) {
				const link = readRegularFile(git, 4096)?.toString("utf-8");
				return link?.startsWith("gitdir:") ? at : null;
			}
			if (hasEntry(join(at, "HEAD"))) return null;
			if (dirname(at) === at) return "";
		}
	} catch {
		return null;
	}
}

/**
 * Git branch (HEAD) of a specific directory. Empty string if none/not a repo.
 * @param {string} [dir] working directory; defaults to the process cwd.
 */
export function branchOf(dir) {
	return runGit(dir, ["branch", "--show-current"], BRANCH_MS).text;
}

/** What a git command prints in `dir`; "" when it fails or takes too long. */
export function gitOutput(dir, ...args) {
	return runGit(dir, args, GIT_MS).text;
}

/**
 * Current git branch (HEAD) of the process cwd. Empty string if none.
 */
export function currentBranch() {
	return branchOf();
}

// ─── Shell command analysis (guard-bash and branch-guard) ───
//
// Both guards decide in two stages. The first is a set of regular expressions
// over the raw command text. What it refuses stays refused, whatever follows.
// The second reads the command with the reader below and may only refuse more:
// the same actions in spellings the expressions miss. Nothing here is ever used
// to let a command through, so it does not have to be complete. It is a tolerant
// reader of the POSIX/bash/zsh syntax assistants write, not a shell.
//
// A hook that is cancelled for taking too long does not stop the command. So the
// first stage takes linear time, and the second has a budget: a command it
// cannot finish reading is refused (see isTooMuch), not waved through.

/** Finds `re` at or after a position, and remembers the answer. */
function finder(re, text) {
	const g = new RegExp(re.source, `${re.flags.replace("g", "")}g`);
	let from = -1;
	let hit = null;
	return (at) => {
		if (from >= 0 && from <= at && (!hit || hit.start >= at)) return hit;
		g.lastIndex = at;
		const m = g.exec(text);
		from = at;
		hit = m && { start: m.index, end: m.index + m[0].length };
		return hit;
	};
}

const LINE_BREAK = /[\n\r\u2028\u2029]/; // what `.` does not match

/**
 * The regular expression `first.*second.*…` as a scan in linear time, with the
 * same answer: each part is looked for behind the one before, on the same line.
 * A first part that ends in `\s` stands for `\s+`, which can end on a later
 * line. The other parts must not match a line break, except the last one.
 */
export function inOrder(first, ...rest) {
	const spaces = first.source.endsWith("\\s");
	return {
		test(text) {
			const finders = rest.map((re) => finder(re, text));
			const nextFirst = finder(first, text);
			const nextBreak = finder(LINE_BREAK, text);
			const nextWord = finder(/\S/, text);
			let covered = -1;
			for (let m = nextFirst(0); m; m = nextFirst(m.end)) {
				// The next part can start anywhere from here to the end of the line.
				const start = spaces ? (nextWord(m.end)?.start ?? text.length) : m.end;
				const end = nextBreak(start)?.start ?? text.length;
				// On a line that was looked at from further left there is nothing new.
				if (end <= covered) continue;
				covered = end;
				let at = m.end;
				const found = finders.every((find) => {
					const hit = find(at);
					if (!hit || hit.start > end) return false;
					at = hit.end;
					return true;
				});
				if (found) return true;
			}
			return false;
		},
	};
}

/** Stage 1 of guard-bash: never allowed. */
export const HARD_RULES = [
	/rm\s+-rf\s+\//i,
	/rm\s+-rf\s+\*/i,
	/git\s+push\s+--force\s+origin\s+(main|master)/i,
	/git\s+reset\s+--hard\s+origin\//i,
	/chmod\s+777/i,
	inOrder(/curl/i, /\|\s*(bash|sh|zsh)/i),
	inOrder(/wget/i, /\|\s*(bash|sh|zsh)/i),
	/>\s*\/etc\//i,
	/mkfs\./i,
	inOrder(/dd\s+if=/i, /of=\/dev\//i),
	inOrder(/cat\s/i, /\.(env|pem|key|secret)/i, /\|\s*(curl|nc|wget)/i),
	inOrder(
		/echo\s/i,
		/\$/,
		/password|secret|token|key/i,
		/\|\s*(curl|nc|wget)/i,
	),
];

/** Stage 1 of guard-bash: blocked with a hint. */
export const SOFT_RULES = [
	inOrder(/rm\s/i, /-[rR]/, /-[fF]/),
	inOrder(/rm\s/i, /-[fF]/, /-[rR]/),
	/rm\s+-rf\s+/i,
	/git\s+push\s+--force/i,
	/git\s+reset\s+--hard/i,
	/git\s+clean\s+-fd/i,
	/>\s*\/usr\//i,
	/>\s*\/opt\//i,
	/sudo\s+rm/i,
	/sudo\s+chmod/i,
	/sudo\s+chown/i,
	inOrder(/npx\s/i, /--yes/i, /rm/i),
];

/** Stage 1 of branch-guard: --force, --force-with-lease or -f. */
export const FORCE_PUSH_RULE = inOrder(/git\s+push/, /--force\b|\s-f\b/);

// The budget of the second stage, for everything it does for one command. Work
// is counted in characters and list entries handled, so that the answer does not
// depend on the machine; the clock is there for what the count misses.
const MAX_WORK = 12_000_000;
const MAX_MS = 3000;
const CLOCK_EVERY = 20_000;
const GIT_COST = 250_000; // starting one git process
const budget = { work: 0, clock: 0, until: 0 };

class TooMuch extends Error {}

/** Starts the clock; analyzeCommand() does it when the hook has not. */
export function startBudget(ms = MAX_MS) {
	budget.work = 0;
	budget.clock = CLOCK_EVERY;
	budget.until = Date.now() + ms;
}

function startClock() {
	if (!budget.until) startBudget();
}

/** Counts work of the second stage; throws when there has been too much. */
export function spend(units) {
	budget.work += units;
	if (budget.work > MAX_WORK) throw new TooMuch("command too long to follow");
	if (budget.work < budget.clock) return;
	budget.clock = budget.work + CLOCK_EVERY;
	if (Date.now() > budget.until) throw new TooMuch("out of time");
}

/** Did the second stage give up on the size of a command, not on its form? */
export const isTooMuch = (e) => e instanceof TooMuch || e instanceof RangeError;

export const TOO_MUCH_REASON =
	"This command is too long or too deeply nested to check. Split it into smaller commands.";

/** What a guard says when it fails itself: it cannot vouch for the command. */
export function faultReason(e) {
	const name = /^\w{1,40}$/.test(e?.name) ? e.name : "Error";
	return `The guard could not check this command because of an internal error (${name}). Ask the user to run it themselves if it is safe.`;
}

/**
 * Remove heredoc bodies from a command so text inside a commit-message heredoc
 * (e.g. a literal "git commit" line) is not mistaken for an operation. The
 * command text BEFORE the `<<` on the opening line is kept (so a real
 * `git commit -F - <<'EOF'` is still detected).
 * @param {string} command
 * @returns {string}
 */
export function stripHeredocs(command) {
	const lines = String(command || "").split("\n");
	const out = [];
	let tag = null;
	for (const line of lines) {
		if (tag) {
			if (line.trim() === tag) tag = null; // body terminator — drop it too
			continue;
		}
		// `<<TAG` heredoc opener — but NOT the `<<<` here-string operator
		// (matching inside `<<<` would swallow the rest of the command and let a
		// later `git commit` slip past the guard). Lookbehind/ahead reject a 3rd `<`.
		const m = line.match(/(?<!<)<<-?(?!<)\s*['"]?([A-Za-z_]\w*)['"]?/);
		if (m) {
			tag = m[1];
			out.push(line.slice(0, m.index));
			continue;
		}
		out.push(line);
	}
	return out.join("\n");
}

/**
 * Split a command into top-level segments on &&, ||, ;, |, and newlines.
 * `||` is matched before `|` so it is not split twice. Best-effort (does not
 * parse quotes/subshells); callers fall back to conservative behavior.
 * @param {string} command
 * @returns {string[]}
 */
export function splitSegments(command) {
	return String(command || "")
		.split(/&&|\|\||;|\n|\|/)
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * Resolve the directory a git command actually targets: `git -C <path>`, else a
 * leading `cd`/`pushd <path>`, else baseDir. A path that doesn't exist falls
 * back to baseDir (fail-closed: evaluate the base repo rather than guess).
 * @param {string} command
 * @param {string} baseDir
 * @returns {string}
 */
export function resolveTargetDir(command, baseDir) {
	const base = baseDir || process.cwd();
	const stripped = stripHeredocs(command);
	const gc = stripped.match(/\bgit\s+-C\s+(['"]?)([^\s'"]+)\1/);
	if (gc) {
		const p = resolve(base, gc[2]);
		return existsSync(p) ? p : base;
	}
	const cd = stripped.match(/^\s*(?:cd|pushd)\s+(['"]?)([^\s'"&|;]+)\1/);
	if (cd) {
		const p = resolve(base, cd[2]);
		return existsSync(p) ? p : base;
	}
	return base;
}

/**
 * True if `text` invokes `git commit`, tolerating git global options between
 * `git` and the subcommand (e.g. `git -C <path> commit`, `git -c k=v commit`,
 * `git --no-pager commit`). A plain substring/`git\s+commit` test misses the
 * `-C <path>` form used to target another repo.
 * @param {string} text
 * @returns {boolean}
 */
export function isGitCommit(text) {
	const src = String(text || "");
	const option = /-C\s+\S+\s+|-c\s+\S+\s+|--[\w-]+(?:=\S+)?\s+/y;
	const commit = /commit\b/y;
	// Where one option ends depends on nothing before it, so every position has
	// to be looked at once only, however many `git` lead to it.
	const seen = new Set();
	for (const m of src.matchAll(/\bgit\s+/g)) {
		let at = m.index + m[0].length;
		while (!seen.has(at)) {
			seen.add(at);
			commit.lastIndex = at;
			if (commit.test(src)) return true;
			option.lastIndex = at;
			at += option.exec(src)?.[0].length ?? 0;
		}
	}
	return false;
}

/**
 * The branch a `git commit` in this command would land on: start from
 * baseBranch and apply any `git switch`/`checkout` (incl. `-c`/`-b` creation)
 * that appears BEFORE the commit segment. Heredoc bodies are stripped first.
 * @param {string} command
 * @param {string} baseBranch  branch of the target dir at invocation time
 * @returns {string}
 */
export function effectiveBranchForCommit(command, baseBranch) {
	const segs = splitSegments(stripHeredocs(command));
	let tracked = baseBranch;
	for (const seg of segs) {
		if (isGitCommit(seg)) break; // evaluate as of the commit
		// Track switch/checkout to a branch before the commit. Handles create
		// flags (-c/-C/-b/-B/--create), and quoted branch names that contain
		// spaces ("feat space") which an unquoted [^\s] capture would truncate.
		const m = seg.match(
			/\bgit\s+(?:switch|checkout)\s+(?:-[cCbB]\s+|--create\s+)?(?!-)(?:"([^"]+)"|'([^']+)'|(\S+))/,
		);
		if (m) tracked = m[1] || m[2] || m[3];
	}
	return tracked;
}

// A word is a list of parts (literal text, variable, substitution). Expanding
// it gives patterns: text in which a quoted special character has a backslash,
// so that `"*"` and `*` stay different, and UNKNOWN stands for whatever cannot
// be told without running the command. shellText() gives the plain text.

export const UNKNOWN = "\uFFFD";
const FIELD_BREAK = "\uE000"; // blank from an unquoted variable: splits the word
const MAX_DEPTH = 40;
const MAX_LENGTH = 1_000_000; // of one word; `x=$x$x` doubles every time

const escapePattern = (s) =>
	s.replace(/\uE000/g, "?").replace(/[\\*?[\](){},~!]/g, (c) => `\\${c}`);

/** The text of a pattern, without the backslashes that mark quoted characters. */
export function shellText(pattern) {
	return String(pattern).replace(/\\([\s\S])/g, "$1");
}

const CLOSING_WORD = {
	if: "fi",
	while: "done",
	until: "done",
	for: "done",
	select: "done",
	case: "esac",
	"{": "}",
};
const FILLER_WORDS = new Set(["then", "do", "else", "elif", "!"]);
// `time` in front of a compound command, and `coproc` with or without a name.
const TIMED_GROUP = /\s+(?:-p\s+)?(?=[{(]|(?:if|for|while|until|case)\s)/y;
const COPROC_NAME = /\s+[A-Za-z_]\w*\s+(?=[{(])/y;
const REDIRECT = /&>>|&>|<<<|<<-|<<|<>|<&|<|>>|>\||>&|>/y;
const META = /[ \t\r\n;|&()<>]/;
const ANSI_C = { n: "\n", t: "\t", r: "\r", a: "", b: "", e: "", f: "", v: "" };

class ShellReader {
	constructor(src, depth = 0) {
		spend(src.length + 1);
		this.src = src;
		this.pos = 0;
		this.depth = depth;
		this.level = 0;
		this.pending = []; // here-documents whose body has not been reached
	}

	/**
	 * Pipelines up to `closer` (")" or a closing word) or the end of the text.
	 * Each has the separator before it (`op`) and after it (`end`).
	 */
	list(closer = null) {
		if (++this.depth > MAX_DEPTH) throw new TooMuch("nested too deeply");
		this.level++;
		const { src } = this;
		const list = [];
		let op = "";
		let stages = [];
		let stage = [];
		let cur = null;
		let functionName = null;
		const push = (node) => {
			const named = functionName !== null;
			stage.push(
				named ? { type: "function", name: functionName, body: node } : node,
			);
			functionName = null;
		};
		const command = () => {
			cur ??= { type: "simple", assigns: [], words: [], redirs: [] };
			return cur;
		};
		const endStage = () => {
			if (cur) push(cur);
			if (stage.length) stages.push(stage);
			cur = null;
			stage = [];
		};
		const endPipeline = (length) => {
			endStage();
			const end = src.slice(this.pos, this.pos + length);
			// A line break after a separator (`a &&`, `;;`) changes nothing.
			const continued = end === "\n" && op && !stages.length;
			if (stages.length) {
				list.push({ op, stages, end });
			}
			stages = [];
			if (!continued) op = end;
			this.pos += length;
		};
		const group = (inner, extra) => {
			if (cur) push(cur);
			cur = null;
			push({ type: "group", list: inner, ...extra });
		};

		while (this.pos < src.length) {
			const c = src[this.pos];
			if (c === " " || c === "\t" || c === "\r") {
				this.pos++;
			} else if (c === "\\" && src[this.pos + 1] === "\n") {
				this.pos += 2;
			} else if (c === "\n") {
				// After `|` the pipeline goes on.
				if (stages.length && !stage.length && !cur) this.pos++;
				else endPipeline(1);
				this.hereDocuments();
			} else if (c === "#") {
				while (this.pos < src.length && src[this.pos] !== "\n") this.pos++;
			} else if (src.startsWith("&&", this.pos)) {
				endPipeline(2);
			} else if (src.startsWith("||", this.pos)) {
				endPipeline(2);
			} else if (c === "|") {
				endStage();
				this.pos += src[this.pos + 1] === "&" ? 2 : 1;
			} else if (c === ";") {
				endPipeline(/^;;&|^;[;&|]/.exec(src.slice(this.pos))?.[0].length ?? 1);
			} else if (c === "&" && src[this.pos + 1] !== ">") {
				endPipeline(1);
			} else if (c === ")") {
				// Without an opening bracket it ends the pattern of a `case`.
				if (closer === ")") {
					this.pos++;
					break;
				}
				endPipeline(1);
			} else if (c === "(") {
				const empty = /^\(\s*\)/.exec(src.slice(this.pos, this.pos + 80));
				const atStart = !cur?.words.length;
				if (!atStart && empty) {
					// `name ()`: what follows is the body.
					this.pos += empty[0].length;
					functionName = literal(cur.words[0]);
					cur = null;
				} else if (atStart && this.arithmeticEnd(this.pos) > 0) {
					const end = this.arithmeticEnd(this.pos);
					command().words.push(this.textWord(src.slice(this.pos + 2, end - 2)));
					this.pos = end;
				} else {
					const from = this.pos++;
					const inner = this.list(")");
					// Behind a word it is a zsh pattern, `rm (a|b)`, if anything.
					const text = src.slice(from, this.pos);
					if (!atStart) cur.words.push([{ type: "text", text, quoted: false }]);
					group(inner, { subshell: true });
				}
			} else if (
				(c === "<" || c === ">" || c === "&") &&
				!this.atProcessSub()
			) {
				this.redirect(command());
			} else {
				const start = this.pos;
				const word = this.word(!cur?.words.length);
				const next = src[this.pos];
				const plain = /^[\w{}!-]+$/.test(src.slice(start, this.pos))
					? src.slice(start, this.pos)
					: "";
				// `2>file`: the number belongs to the redirection.
				if (/^(\d+|\{\w+\})$/.test(plain) && (next === "<" || next === ">")) {
					if (!this.atProcessSub()) {
						this.redirect(command());
						continue;
					}
				}
				const first = !cur?.words.length && !cur?.assigns.length;
				if (first && plain && plain === closer) break;
				if (first && FILLER_WORDS.has(plain)) continue;
				if (first && plain === "coproc") {
					this.skip(COPROC_NAME);
					continue;
				}
				if (first && plain === "time" && this.skip(TIMED_GROUP)) continue;
				if (first && plain === "function") {
					this.blanks();
					functionName = literal(this.word());
					const parens = /^\s*\(\s*\)/.exec(src.slice(this.pos, this.pos + 80));
					if (parens) this.pos += parens[0].length;
					continue;
				}
				if (first && src.startsWith("[[", start) && this.pos === start + 2) {
					this.condition(command(), word);
					continue;
				}
				if (first && Object.hasOwn(CLOSING_WORD, plain)) {
					const header = [];
					if (plain === "for" || plain === "select" || plain === "case") {
						this.header(header, plain === "case");
					}
					const inner = this.list(CLOSING_WORD[plain]);
					group(inner, { keyword: plain, header });
					continue;
				}
				const assignment = !cur?.words.length && isAssignment(word);
				if (next === "(" && isAssignment(word)) {
					this.pos++;
					word.push({ type: "array", words: this.arrayWords() });
				}
				(assignment ? command().assigns : command().words).push(word);
			}
		}
		endStage();
		if (stages.length) list.push({ op, stages, end: "" });
		this.level--;
		this.depth--;
		return list;
	}

	/** Step over what `re` (sticky) matches here; false when it does not. */
	skip(re) {
		re.lastIndex = this.pos;
		const m = re.exec(this.src);
		if (m) this.pos += m[0].length;
		return m !== null;
	}

	blanks() {
		while (/[ \t\r]/.test(this.src[this.pos] ?? "")) this.pos++;
	}

	atProcessSub() {
		return /^[<>]\(/.test(this.src.slice(this.pos, this.pos + 2));
	}

	/** The words after `for`/`case`, up to the separator or the `in` of a case. */
	header(words, isCase) {
		for (;;) {
			this.blanks();
			const c = this.src[this.pos];
			if (c === undefined || c === ";" || c === "\n") return;
			const end = c === "(" ? this.arithmeticEnd(this.pos) : -1;
			if (end > 0) {
				words.push(this.textWord(this.src.slice(this.pos + 2, end - 2)));
				this.pos = end;
				continue;
			}
			const start = this.pos;
			const word = this.word();
			if (this.pos === start) return;
			words.push(word);
			if (isCase && this.src.slice(start, this.pos) === "in") return;
		}
	}

	/** `[[ … ]]`: inside it `<`, `>`, `|` and brackets are not shell operators. */
	condition(cmd, open) {
		cmd.words.push(open);
		while (this.pos < this.src.length) {
			const c = this.src[this.pos];
			if (/\s/.test(c)) {
				this.pos++;
				continue;
			}
			const start = this.pos;
			const word = this.word();
			if (this.pos === start) {
				this.pos++;
				continue;
			}
			cmd.words.push(word);
			if (this.src.slice(start, this.pos) === "]]") return;
		}
	}

	arrayWords() {
		const words = [];
		while (this.pos < this.src.length) {
			const c = this.src[this.pos];
			if (c === ")") {
				this.pos++;
				return words;
			}
			const start = this.pos;
			if (!/\s/.test(c)) words.push(this.word());
			if (this.pos === start) this.pos++;
		}
		return words;
	}

	redirect(cmd) {
		REDIRECT.lastIndex = this.pos;
		const op = REDIRECT.exec(this.src)[0];
		this.pos += op.length;
		this.blanks();
		const from = this.pos;
		const redir = { op, target: this.word() };
		cmd.redirs.push(redir);
		if (op !== "<<" && op !== "<<-") return;
		const raw = this.src.slice(from, this.pos);
		this.pending.push({
			redir,
			tag: raw.replace(/\\(.)|['"]/g, "$1"),
			literal: /['"\\]/.test(raw),
			tabs: op === "<<-",
		});
	}

	/** Bodies of the here-documents opened on the line that just ended. */
	hereDocuments() {
		for (const doc of this.pending.splice(0)) {
			const start = this.pos;
			let end = this.src.length;
			let next = end;
			for (let at = start; at < this.src.length; ) {
				const eol = this.src.indexOf("\n", at);
				const stop = eol < 0 ? this.src.length : eol;
				let line = this.src.slice(at, stop).replace(/\r$/, "");
				if (doc.tabs) line = line.replace(/^\t+/, "");
				if (line === doc.tag) {
					end = at;
					next = Math.min(stop + 1, this.src.length);
					break;
				}
				// `$(cat <<EOF … EOF)`: the bracket ends the document as well.
				if (
					this.level > 1 &&
					line.startsWith(doc.tag) &&
					/^\s*\)/.test(line.slice(doc.tag.length))
				) {
					end = at;
					next = this.src.indexOf(")", at + doc.tag.length);
					break;
				}
				at = stop + 1;
			}
			const body = this.src.slice(start, end);
			doc.redir.body = doc.literal
				? [{ type: "text", text: body, quoted: true }]
				: this.textWord(body);
			this.pos = next;
		}
	}

	/**
	 * One word; empty when the next character cannot start one. `atStart`: it is
	 * where a command begins, so `!(` is a negated subshell and not a pattern.
	 */
	word(atStart = false) {
		const { src } = this;
		const parts = [];
		const text = (value, quoted) => {
			const last = parts.at(-1);
			if (last?.type === "text" && last.quoted === quoted) last.text += value;
			else parts.push({ type: "text", text: value, quoted });
		};
		while (this.pos < src.length) {
			const c = src[this.pos];
			if (c === "\\") {
				const next = src[this.pos + 1];
				if (next !== "\n") text(next ?? "", true);
				this.pos += 2;
			} else if (c === "'") {
				const end = src.indexOf("'", this.pos + 1);
				const stop = end < 0 ? src.length : end;
				text(src.slice(this.pos + 1, stop), true);
				this.pos = stop + 1;
			} else if (c === '"') {
				this.pos++;
				text("", true);
				parts.push(...this.quoted('"'));
			} else if (c === "$" && src[this.pos + 1] === "'") {
				this.pos += 2;
				text(this.ansiC(), true);
			} else if (c === "$" && src[this.pos + 1] === '"') {
				this.pos++;
			} else if (c === "$") {
				parts.push(this.dollar(false));
			} else if (c === "`") {
				parts.push(this.backtick(false));
			} else if (
				this.atProcessSub() ||
				(c === "=" && !parts.length && src[this.pos + 1] === "(")
			) {
				this.pos += 2;
				parts.push({ type: "process", list: this.list(")") });
			} else if (
				c === "(" &&
				parts.at(-1)?.quoted === false &&
				/[?*+@!]$/.test(parts.at(-1).text ?? "")
			) {
				if (atStart && parts.length === 1 && parts[0].text === "!")
					return parts;
				const end = this.balanced(this.pos);
				text(src.slice(this.pos, end), false);
				this.pos = end;
			} else if (META.test(c)) {
				break;
			} else {
				text(c, false);
				this.pos++;
			}
		}
		this.pos = Math.min(this.pos, src.length);
		return parts;
	}

	/** Double-quoted text up to `close`, or to the end when there is none. */
	quoted(close = null) {
		const { src } = this;
		const parts = [];
		let from = this.pos;
		let value = "";
		const flush = () => {
			value += src.slice(from, this.pos);
			if (value) parts.push({ type: "text", text: value, quoted: true });
			value = "";
		};
		while (this.pos < src.length) {
			const c = src[this.pos];
			if (c === close) {
				flush();
				this.pos++;
				return parts;
			}
			if (c === "\\" && /[$`"\\\n]/.test(src[this.pos + 1] ?? "")) {
				value += src.slice(from, this.pos);
				from = this.pos + (src[this.pos + 1] === "\n" ? 2 : 1);
				this.pos += 2;
			} else if (c === "$" || c === "`") {
				flush();
				parts.push(c === "$" ? this.dollar(true) : this.backtick(true));
				from = this.pos;
			} else {
				this.pos++;
			}
		}
		flush();
		return parts;
	}

	/** Text that is expanded like a double-quoted string (here-document, `${x-…}`). */
	textWord(text) {
		return new ShellReader(text, this.depth).quoted();
	}

	ansiC() {
		let value = "";
		while (this.pos < this.src.length) {
			const c = this.src[this.pos++];
			if (c === "'") return value;
			if (c !== "\\") {
				value += c;
				continue;
			}
			const code =
				/^(?:x([\da-f]{1,2})|u([\da-f]{1,4})|U([\da-f]{1,6})|([0-7]{1,3}))/i.exec(
					this.src.slice(this.pos, this.pos + 8),
				);
			if (code) {
				const hex = code[1] ?? code[2] ?? code[3];
				const n = hex ? Number.parseInt(hex, 16) : Number.parseInt(code[4], 8);
				value += n <= 0x10ffff ? String.fromCodePoint(n) : "?";
				this.pos += code[0].length;
			} else {
				const e = this.src[this.pos++] ?? "";
				value += ANSI_C[e] ?? e;
			}
		}
		return value;
	}

	backtick(quoted) {
		const { src } = this;
		let end = this.pos + 1;
		while (end < src.length && src[end] !== "`")
			end += src[end] === "\\" ? 2 : 1;
		const body = src.slice(this.pos + 1, end).replace(/\\([\\`$])/g, "$1");
		this.pos = Math.min(end + 1, src.length);
		const list = new ShellReader(body, this.depth).list();
		return { type: "command", list, quoted };
	}

	/** Everything that starts with a dollar sign. */
	dollar(quoted) {
		const { src } = this;
		const rest = src.slice(this.pos + 1, this.pos + 200);
		if (rest[0] === "(") {
			const end = this.arithmeticEnd(this.pos + 1);
			if (end > 0) {
				const words = [this.textWord(src.slice(this.pos + 3, end - 2))];
				this.pos = end;
				return { type: "number", words };
			}
			this.pos += 2;
			return { type: "command", list: this.list(")"), quoted };
		}
		if (rest[0] === "{") {
			const end = this.balanced(this.pos + 1, quoted);
			const body = src.slice(this.pos + 2, end - 1);
			this.pos = end;
			const m = /^(\w+|[@*#?$!-])([\s\S]*)$/.exec(body);
			// `${#x}` is a length, everything else unusual cannot be told.
			if (/^#\w+$/.test(body)) return { type: "number", words: [] };
			const op = /^:?[-=+?]/.exec(m?.[2] ?? "")?.[0] ?? "";
			return {
				type: "variable",
				name: m?.[1] ?? "",
				op,
				tail: m?.[2] ?? body,
				arg: this.textWord((m?.[2] ?? body).slice(op.length)),
				quoted,
			};
		}
		const name = /^(?:[A-Za-z_]\w*|[\d@*#?$!-])/.exec(rest)?.[0];
		if (!name) {
			this.pos++;
			return { type: "text", text: "$", quoted: true };
		}
		this.pos += 1 + name.length;
		return { type: "variable", name, op: "", tail: "", arg: [], quoted };
	}

	/** End of `((…))` starting at `at`, or -1 when it is not arithmetic. */
	arithmeticEnd(at) {
		if (this.src[at] !== "(" || this.src[at + 1] !== "(") return -1;
		let depth = 0;
		for (let i = at; i < this.src.length; i++) {
			const c = this.src[i];
			if (c === "(") depth++;
			else if (c === ")" && --depth === 1) {
				spend(i - at);
				return this.src[i + 1] === ")" ? i + 2 : -1;
			}
		}
		spend(this.src.length - at);
		return -1;
	}

	/** Position after the bracket that closes the one at `at`; quotes respected. */
	balanced(at, inQuotes = false) {
		const open = this.src[at];
		const close = open === "(" ? ")" : "}";
		let depth = 0;
		for (let i = at; i < this.src.length; i++) {
			const c = this.src[i];
			if (c === "\\") i++;
			else if (c === "'" && !inQuotes) {
				const end = this.src.indexOf("'", i + 1);
				if (end < 0) break;
				i = end;
			} else if (c === open) depth++;
			else if (c === close && --depth === 0) {
				spend(i - at);
				return i + 1;
			}
		}
		spend(this.src.length - at);
		return this.src.length;
	}
}

/** The text of a word that holds no variable or substitution. */
const literal = (word) => word.map((part) => part.text ?? "").join("");

const isAssignment = (word) =>
	word[0]?.type === "text" &&
	!word[0].quoted &&
	/^[A-Za-z_]\w*\+?=/.test(word[0].text);

/** Does an assignment set one of GIT_PLACES? */
const setsGitPlace = (word) =>
	GIT_PLACES.includes(/^\w+/.exec(word[0].text)?.[0]);

/** Built-ins after which `NAME=value` in front of them may still hold. */
const KEEPS_SETTINGS = /^(:|\.|source|eval|export|readonly|set|unset|trap)$/;

/**
 * The first `{…}` in a pattern that has a comma of its own: where it starts and
 * ends, and its commas. One pass, whatever is left open. Null when there is none.
 */
function firstBrace(pattern) {
	const open = [];
	let first = null;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === "\\") i++;
		else if (c === "{") open.push({ start: i, commas: [] });
		else if (c === ",") open.at(-1)?.commas.push(i);
		else if (c === "}" && open.length) {
			const brace = open.pop();
			if (brace.commas.length && (!first || brace.start < first.start))
				first = { ...brace, end: i };
			if (first && !open.length) return first;
		}
	}
	return first;
}

/** Bash brace expansion on a pattern; `{1..3}` and quoted braces stay. */
function expandBraces(pattern, left = { count: 64 }) {
	if (!pattern.includes("{")) return [pattern];
	spend(pattern.length);
	const brace = firstBrace(pattern);
	if (!brace) return [pattern];
	const { start, end, commas } = brace;
	return [start, ...commas].flatMap((at, i) => {
		if (--left.count < 0) return [UNKNOWN];
		const item = pattern.slice(at + 1, commas[i] ?? end);
		return expandBraces(
			pattern.slice(0, start) + item + pattern.slice(end + 1),
			left,
		);
	});
}

/** Command words that run the command named in their own arguments. */
const PREFIXES = {
	sudo: { value: "ugpCcrtThUDRa", skip: 0 },
	doas: { value: "uC", skip: 0 },
	env: { value: "uCP", skip: 0 },
	command: { value: "", skip: 0 },
	builtin: { value: "", skip: 0 },
	exec: { value: "a", skip: 0 },
	nohup: { value: "", skip: 0 },
	setsid: { value: "", skip: 0 },
	time: { value: "fo", skip: 0 },
	nice: { value: "n", skip: 0 },
	ionice: { value: "cn", skip: 0 },
	stdbuf: { value: "ioe", skip: 0 },
	caffeinate: { value: "tw", skip: 0 },
	timeout: { value: "ks", skip: 1 },
	chroot: { value: "", skip: 1 },
	busybox: { value: "", skip: 0 },
	toybox: { value: "", skip: 0 },
	noglob: { value: "", skip: 0 },
	nocorrect: { value: "", skip: 0 },
	repeat: { value: "", skip: 1 },
	"{": { value: "", skip: 0 },
	xargs: { value: "IRnPLsdEaJS", skip: 0 },
};
const LONG_WITH_VALUE = new Set([
	...["--user", "--group", "--prompt", "--chdir", "--host", "--unset"],
	...["--signal", "--kill-after", "--adjustment", "--class", "--classdata"],
	...["--input", "--output", "--error", "--max-args", "--interval"],
	...["--max-procs", "--delimiter", "--arg-file"],
	...["--rcfile", "--init-file"],
]);
/** `su` and `sg` take a user or group before their options. */
const SHELLS = new Set([
	...["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish", "rbash"],
	...["csh", "tcsh", "su", "sg"],
]);
/** Programs that take a command line as one argument in quotes. */
const RUNNERS = new Set([
	...["docker", "podman", "kubectl", "vagrant", "runuser", "script", "flock"],
	...["tmux", "screen", "parallel", "entr", "nodemon", "concurrently"],
	...["hyperfine", "npx", "npm", "pnpm", "yarn", "bunx"],
]);
/** Runners that start the program once per line they read, or name they find. */
const LINE_FEEDERS = new Set(["parallel", "fd", "fdfind"]);
/** Programs for which the name of another program is only text. */
const NAMES_ONLY = new Set([
	...["", "echo", "printf", "yes", "grep", "egrep", "fgrep", "rg", "ag", "ack"],
	...["man", "which", "type", "whence", "where", "whereis", "whatis"],
	...["apropos", "help", "info", "tldr", "history", "unalias", "test"],
	...["[", "[[", ":", "true", "false", "ls", "cat", "less", "more", "head"],
	...["tail", "tee", "touch", "mkdir", "cp", "mv", "ln", "sed", "awk", "jq"],
	...["curl", "wget", "export", "local", "declare", "typeset", "readonly"],
	...["unset", "read", "for", "hash", "file", "stat", "command"],
	...["wc", "diff", "sort", "shasum", "rm", "chmod"],
]);
/** Programs the guards have rules for, as far as other commands start them. */
const JUDGED =
	/^(rm|git|chmod|dd|curl|wget2?|mkfs(\..+)?|sudo|doas|env|xargs|(ba|z|da|k)?sh)$/;
/** Homebrew installs the GNU tools under names with a `g` in front. */
const GNU_NAME =
	/^g(rm|dd|chmod|chown|cat|head|tail|tee|echo|printf|base64|env|nice|nohup|stdbuf|time|timeout|xargs|find)$/;

const CURRENT_BRANCH_COMMANDS = new Set([
	"git branch --show-current",
	"git rev-parse --abbrev-ref HEAD",
	"git symbolic-ref --short HEAD",
]);
const MAX_VALUES = 64; // of one variable
const MAX_STEPS = 20_000; // commands followed

/**
 * Name of the program a command word starts: no directory, no `.exe`, and in
 * lower case, because `RM` starts rm on the usual macOS and Windows disks.
 */
const programName = (pattern) =>
	shellText(pattern)
		.replace(/^.*[\\/]/, "")
		.replace(/\.exe$/i, "")
		.toLowerCase()
		.replace(GNU_NAME, "$1");

/**
 * The same for a word only the shell can tell. `$(which curl)` and `$CURL` name
 * the program all the same.
 */
function nameOf(arg) {
	const name = programName(arg.p);
	if (!name.includes(UNKNOWN)) return name;
	const words = arg.subs.flatMap((c) => c.texts.map(programName));
	for (const v of arg.vars) words.push(...v.toLowerCase().split("_"));
	const known = words.find((w) => JUDGED.test(w));
	return known ?? (words.includes("shell") ? "sh" : name);
}

/** True for a program that runs the text it reads as shell commands. */
export function isShellProgram(name) {
	return SHELLS.has(name);
}

/** Index of the first argument that is not an option (or an option's value). */
function skipOptions(args, value) {
	let i = 0;
	for (; i < args.length; i++) {
		const a = shellText(args[i].p);
		if (a === "--") return i + 1;
		if (!/^[-+]./.test(a)) break; // `bash +e`
		if (a.startsWith("--")) {
			if (LONG_WITH_VALUE.has(a)) i++;
			continue;
		}
		// In `-uroot` the value is attached, in `-u root` it is the next word.
		const at = [...a].findIndex((c, k) => k > 0 && value.includes(c));
		if (at === a.length - 1) i++;
	}
	return Math.min(i, args.length);
}

/** Value of the first option in `texts` that `re` matches (attached or next). */
function optionValue(texts, re) {
	const i = texts.findIndex((t) => re.test(t));
	return i < 0 ? undefined : re.exec(texts[i])[1] || (texts[i + 1] ?? "");
}

const totalLength = (list) => list.reduce((sum, s) => sum + s.length, 0);

/** The replacement string of an xargs command, if it uses one. */
function xargsPlaceholder(texts) {
	const optional = /^(?:-\w*i(.*)|--replace(?:=(.*))?)$/;
	const m = texts.map((t) => optional.exec(t)).find(Boolean);
	if (m) return m[1] || m[2] || "{}";
	return optionValue(texts, /^-[0oprtx]*[IJ](.*)$/);
}

function union(a, b) {
	spend(a.length + b.length);
	return [...new Set([...a, ...b])];
}

/**
 * Follows a parsed command without running anything and lists every program it
 * starts, in order, including those in substitutions, `sh -c` strings, `xargs`
 * and `find -exec`. Every branch is taken once. A variable has the value it was
 * given last, and also the ones before when that assignment may be skipped.
 *
 * `ctx` is what a command finds: `state` (working directory and variables, which
 * it may change; `exported` has those of GIT_PLACES that programs get to see, and
 * `unseen` says that it went to a directory that cannot be entered), `piped` (commands whose output it reads) and `certain` (it
 * runs in any case, not only behind `&&`, `||` or in a loop or condition).
 */
class ShellWalker {
	constructor() {
		this.depth = 0;
		this.steps = 0;
		this.functions = new Map(); // name -> body, or the words of an alias
		this.running = new Set(); // functions and script files being followed
		this.origins = new Map(); // variable -> commands its value came from
		this.scripts = new Map(); // file written by this command -> its text
	}

	script(text, ctx) {
		if (++this.depth > MAX_DEPTH) throw new TooMuch("nested too deeply");
		const cmds = this.list(new ShellReader(text, this.depth).list(), ctx);
		this.depth--;
		return cmds;
	}

	/** The same context for something that runs in a shell of its own. */
	apart(ctx) {
		const { state } = ctx;
		spend(state.vars.size * 4 + state.dirs.length);
		const own = {
			...state,
			dirs: [...state.dirs],
			vars: new Map(state.vars),
			exported: new Set(state.exported),
		};
		return { ...ctx, state: own };
	}

	list(list, ctx) {
		return list.flatMap(({ op, stages, end }) => {
			const own = end === "&" || stages.length > 1 ? this.apart(ctx) : ctx;
			const certain = ctx.certain && op !== "&&" && op !== "||";
			const cmds = [];
			for (const stage of stages) {
				const before = [...ctx.piped, ...cmds];
				const fed = this.fed(stage, { ...own, certain, piped: before });
				for (const node of stage) {
					const input = node.type === "simple" ? [] : fed;
					const piped = [...ctx.piped, ...cmds, ...input];
					spend(piped.length);
					cmds.push(...this.node(node, { ...own, certain, piped }));
				}
			}
			return cmds;
		});
	}

	/** What a loop or a group reads: `while …; done < file`. */
	fed(stage, ctx) {
		if (stage.length < 2) return [];
		const redirs = stage
			.filter((n) => n.type === "simple" && !n.words.length)
			.flatMap((n) => n.redirs)
			.filter((r) => r.op.startsWith("<"));
		if (!redirs.length) return [];
		const node = { type: "simple", assigns: [], words: [], redirs };
		return this.simple(node, ctx).map((cmd) =>
			cmd.name ? cmd : { ...cmd, name: "cat" },
		);
	}

	node(node, ctx) {
		if (node.type === "simple") return this.simple(node, ctx);
		if (node.type === "function") {
			this.functions.set(node.name, node.body);
			return this.node(node.body, this.apart(ctx));
		}
		const { keyword, header = [] } = node;
		const own = node.subshell ? this.apart(ctx) : { ...ctx };
		if (keyword && keyword !== "{") own.certain = false;
		const cmds = header.flatMap((w) => this.substitutions(w, own));
		if (keyword === "for" || keyword === "select") {
			const name = shellText(this.expand(header[0] ?? [], own.state)[0] ?? "");
			const values = header
				.slice(2)
				.flatMap((w) => this.expand(w, own.state))
				.slice(0, MAX_VALUES);
			own.state.vars.set(name, values.length ? values : [UNKNOWN]);
		}
		return [...cmds, ...this.list(node.list, own)];
	}

	/** Commands in the substitutions of a word, wherever they are nested. */
	substitutions(word, ctx) {
		return word.flatMap((part) => [
			...(part.list ? this.list(part.list, this.apart(ctx)) : []),
			...(part.arg ? this.substitutions(part.arg, ctx) : []),
			...(part.words ?? []).flatMap((w) => this.substitutions(w, ctx)),
		]);
	}

	/** Every pattern a word can stand for. */
	expand(word, state, { assignment = false } = {}) {
		let results = [""];
		word.forEach((part, i) => {
			let values;
			if (part.type === "text") {
				let text = part.quoted ? escapePattern(part.text) : part.text;
				if (i === 0 && !part.quoted) {
					if (text.startsWith("~/") || (text === "~" && word.length === 1)) {
						text = escapePattern(homeDir()) + text.slice(1);
						// `~name` is the home of somebody else.
					} else if (text.startsWith("~")) text = UNKNOWN + text;
				}
				values = [text];
			} else {
				values = this.values(part, state);
				if (!part.quoted && !assignment) {
					// Outside quotes the value is split, and its `*` is a pattern again.
					values = values.map((v) =>
						v.replace(/[ \t\n]+/g, FIELD_BREAK).replace(/\\([*?[\]])/g, "$1"),
					);
				}
			}
			spend(results.length * values.length + totalLength(values));
			results = results
				.flatMap((r) => values.map((v) => r + v))
				.map((r) => (r.length > MAX_LENGTH ? UNKNOWN : r));
			// Too many to list: one that says nothing, never a part of them.
			if (results.length > MAX_VALUES) results = [UNKNOWN];
		});
		spend(totalLength(results));
		if (assignment) return results.map((r) => r.replaceAll(FIELD_BREAK, " "));
		const isQuoted = word.some((p) => p.quoted && p.type === "text");
		return results
			.flatMap((r) => expandBraces(r))
			.flatMap((r) => r.split(FIELD_BREAK))
			.filter((r) => r !== "" || isQuoted);
	}

	values(part, state) {
		if (part.type === "number") return ["0"];
		if (part.type === "command") return this.output(part.list, state);
		if (part.type !== "variable") return [UNKNOWN];
		const { name, op, tail } = part;
		const known = this.variable(name, state);
		if (/^:?[-=+]$/.test(op)) {
			let other = this.expand(part.arg, state, { assignment: true });
			if (!part.quoted) {
				const home = () => escapePattern(homeDir());
				other = other.map((v) => v.replace(/^\\~(?=\/|$)/, home));
			}
			const own = op.endsWith("+") ? [""] : (known ?? []).filter(Boolean);
			const values = union(own, other);
			if (op.endsWith("=")) state.vars.set(name, values);
			return values;
		}
		// `${x%/}` names the same path as `$x`, `${x[@]}` is a whole array.
		const same = !tail || /^:?\?/.test(tail) || /^(%%?\/|\[[@*]\])$/.test(tail);
		return (same && known) || [UNKNOWN];
	}

	variable(name, state) {
		if (state.vars.has(name)) return state.vars.get(name);
		if (name === "PWD") return [escapePattern(state.cwd)];
		if (name === "HOME") return [escapePattern(homeDir())];
		return null;
	}

	/** What a substitution prints, for the few commands where that is certain. */
	output(list, state) {
		const nodes = list.flatMap((p) => p.stages.flat());
		if (nodes.length !== 1 || nodes[0].type !== "simple") return [UNKNOWN];
		const { words, redirs } = nodes[0];
		const line = words.flatMap((w) => this.expand(w, state)).join(" ");
		if (line === "cat" && redirs[0]?.body) {
			return this.expand(redirs[0].body, state, { assignment: true });
		}
		const said =
			/^(?:echo(?: -[neE]+)*|printf(?: %[sbq](?:\\\\n)?)?) (.*)$/s.exec(line);
		if (said) return [said[1]];
		if (line === "pwd") return [escapePattern(state.cwd)];
		return [CURRENT_BRANCH_COMMANDS.has(line) ? "HEAD" : UNKNOWN];
	}

	assign(word, { state, certain }, from) {
		const [head, ...rest] = word;
		const [, name, plus, value] = /^(\w+)(\+?)=([\s\S]*)$/.exec(head.text);
		const parts = value
			? [{ type: "text", text: value, quoted: false }, ...rest]
			: rest;
		const array = parts.find((p) => p.type === "array");
		const before = this.variable(name, state) ?? [];
		let values = array
			? [array.words.flatMap((w) => this.expand(w, state)).join(FIELD_BREAK)]
			: this.expand(parts, state, { assignment: true });
		if (plus && before.length) {
			const gap = array ? FIELD_BREAK : "";
			values = before.flatMap((b) => values.map((v) => b + gap + v));
		}
		if (GIT_PLACES.includes(name)) {
			if (state.allExport) state.exported.add(name);
			// It may as well be left without a value.
			if (!certain && !before.length) values = [...values, UNKNOWN];
		}
		if (!certain) values = union(before, values);
		const long = values.some((v) => v.length > MAX_LENGTH);
		state.vars.set(
			name,
			long || values.length > MAX_VALUES ? [UNKNOWN] : values,
		);
		if (from.length) {
			this.origins.set(name, union(this.origins.get(name) ?? [], from));
		}
	}

	/** `export GIT_DIR=…`, `export "GIT_DIR=…"`, `declare -x GIT_DIR`. */
	exportPlaces([program, ...rest], words, { state, certain }) {
		if (program !== "export" && !rest.some((t) => /^-\w*x/.test(t))) return;
		const removes = rest.some((t) => /^-\w*n/.test(t));
		const done = words
			.filter(isAssignment)
			.map((w) => /^\w+/.exec(w[0].text)[0]);
		for (const name of GIT_PLACES) {
			const given = rest
				.map((t) => /^(\w+)(?:\+?=(.*))?$/s.exec(t))
				.filter((m) => m?.[1] === name);
			if (!given.length) continue;
			const values = given
				.filter((m) => m[2] !== undefined)
				.map((m) => escapePattern(m[2]));
			if (values.length && !done.includes(name)) state.vars.set(name, values);
			if (removes && certain) state.exported.delete(name);
			else state.exported.add(name);
			if (!certain) {
				state.vars.set(name, [...(state.vars.get(name) ?? []), UNKNOWN]);
			}
		}
	}

	/** Runs a command with settings of its own: `GIT_DIR=x git commit`. */
	runWith(places, args, ctx) {
		if (!places.length) return this.run(args, ctx);
		const { state } = ctx;
		const exported = new Set(state.exported);
		const before = GIT_PLACES.map((name) => [name, state.vars.get(name)]);
		for (const word of places) {
			this.assign(word, { state, certain: true }, []);
			state.exported.add(/^\w+/.exec(word[0].text)[0]);
		}
		const cmds = this.run(args, ctx);
		const stays = KEEPS_SETTINGS.test(shellText(args[0]?.p ?? ""));
		if (stays) {
			for (const word of places) {
				state.vars.set(/^\w+/.exec(word[0].text)[0], [UNKNOWN]);
			}
			return cmds;
		}
		state.exported = exported;
		for (const [name, values] of before) {
			if (values) state.vars.set(name, values);
			else state.vars.delete(name);
		}
		return cmds;
	}

	simple(node, ctx) {
		if (++this.steps > MAX_STEPS) throw new TooMuch("too many commands");
		const { state } = ctx;
		const nested = [];
		/** The commands a word gets its text from, here or through a variable. */
		const subsOf = (word) => {
			const subs = this.substitutions(word, ctx);
			nested.push(...subs);
			for (const { type, name } of word) {
				if (type === "variable") subs.push(...(this.origins.get(name) ?? []));
			}
			spend(subs.length + word.length);
			return subs;
		};
		for (const word of node.assigns) {
			const subs = subsOf(word);
			if (!node.words.length) this.assign(word, ctx, subs);
		}
		const args = node.words.flatMap((word) => {
			const subs = subsOf(word);
			const vars = word.filter((p) => p.type === "variable").map((p) => p.name);
			return this.expand(word, state).map((p) => ({ p, subs, vars }));
		});
		const redirs = node.redirs.map(({ op, target, body }) => ({
			op,
			subs: subsOf(body ?? target),
			vars: (body ?? target)
				.filter((p) => p.type === "variable")
				.map((p) => p.name),
			targets: body ? [] : this.expand(target, state).map(shellText),
			text:
				body && shellText(this.expand(body, state, { assignment: true })[0]),
		}));
		// `export NAME=value` keeps the value a word in quotes would lose.
		const declares = /^(export|local|declare|typeset|readonly)$/;
		if (args.length && declares.test(shellText(args[0].p))) {
			for (const word of node.words) {
				if (isAssignment(word)) this.assign(word, ctx, subsOf(word));
			}
			const texts = args.map((a) => shellText(a.p));
			this.exportPlaces(texts, node.words, ctx);
		}
		const places = node.words.length ? node.assigns.filter(setsGitPlace) : [];
		const cmds = this.runWith(places, args, { ...ctx, redirs });
		return [...nested, ...cmds];
	}

	/** One command line after expansion: the program it starts, and theirs. */
	run(args, ctx) {
		let rest = args;
		let { sudo = false, xargs = false } = ctx;
		let own = ctx;
		while (rest.length) {
			spend(rest.length + rest[0].p.length);
			const name = nameOf(rest[0]);
			const prefix = Object.hasOwn(PREFIXES, name) ? PREFIXES[name] : null;
			if (!prefix) break;
			const options = rest.slice(1);
			const given = options.slice(0, skipOptions(options, prefix.value));
			const texts = given.map((a) => shellText(a.p));
			// `command -v rm` asks, it does not run.
			if (name === "command" && texts.some((t) => /^-\w*[vV]/.test(t))) break;
			sudo ||= name === "sudo" || name === "doas";
			xargs ||= name === "xargs";
			let next = options.slice(given.length);
			if (name === "env") {
				const split = texts.findIndex((t) => /^(-\w*S|--split-string)/.test(t));
				if (split >= 0) {
					const joined = [
						...texts.slice(split),
						...next.map((a) => shellText(a.p)),
					]
						.join(" ")
						.replace(/^(-\w*S|--split-string=?)\s*/, "");
					return this.script(joined, this.apart(own));
				}
			}
			if (name === "env" || name === "sudo") {
				const chdir =
					name === "env" ? /^-[i0v]*C(.*)$/ : /^-[A-Zbeikns]*D(.*)$/;
				const dir =
					optionValue(texts, chdir) ??
					optionValue(texts, /^--chdir(?:=(.*))?$/);
				if (dir !== undefined) {
					own = this.apart(own);
					own.state.cwd = resolve(own.state.cwd, dir);
					if (isClosed(own.state.cwd)) own.state.unseen = true;
				}
				const at = next.findIndex((a) => !/^\w+=/.test(shellText(a.p)));
				const settings = at < 0 ? next : next.slice(0, at);
				own = this.withSettings(name, texts, settings, own);
				next = at < 0 ? [] : next.slice(at);
			}
			next = next.slice(prefix.skip);
			if (!next.length) {
				// `sudo -s` and `sudo -i` start a shell of their own.
				const shell =
					sudo && texts.some((t) => /^-\w*[si]|^--(shell|login)$/.test(t));
				if (!shell) break;
				next = [{ p: "sh", subs: [], vars: [] }];
			}
			if (name === "xargs") {
				// What it reads is put in place of a string, or added at the end.
				const mark = xargsPlaceholder(texts);
				if (mark) {
					const source = [...mark].map(
						(c) => `\\\\?${c.replace(/[^\w\s]/g, "\\$&")}`,
					);
					const re = new RegExp(source.join(""), "g");
					next = next.map((a) => ({ ...a, p: a.p.replace(re, UNKNOWN) }));
				} else next = [...next, { p: UNKNOWN, subs: [], vars: [] }];
			}
			rest = next;
		}
		if (!rest.length && !ctx.redirs.length) return [];
		spend(totalLength(rest.map((a) => a.p)) + ctx.redirs.length + 20);
		const word = rest.length ? shellText(rest[0].p) : "";
		const cmd = {
			name: rest.length ? nameOf(rest[0]) : "",
			word,
			args: rest.slice(1),
			texts: rest.slice(1).map((a) => shellText(a.p)),
			cwd: own.state.cwd,
			env: gitPlaces(own.state),
			unseen: own.state.unseen,
			redirs: ctx.redirs,
			upstream: ctx.piped,
			sudo,
			xargs,
		};
		const cmds = [cmd, ...this.call(word, cmd, own)];
		cmds.push(...this.runFile(word, own));
		this.remember(cmd);
		cmds.push(...this.effects(cmd, own));
		return cmds;
	}

	/** The context `env GIT_DIR=x …`, `env -i …` and `sudo GIT_DIR=x …` make. */
	withSettings(program, options, settings, ctx) {
		const given = new Map();
		for (const arg of settings) {
			const [, name, value] = /^(\w+)=(.*)$/s.exec(shellText(arg.p)) ?? [];
			if (!GIT_PLACES.includes(name)) continue;
			given.set(name, [...(given.get(name) ?? []), escapePattern(value)]);
		}
		let removed = [];
		if (program === "env") {
			const all = options.some((t) => /^(-[0v]*i|--ignore-env)/.test(t));
			removed = options.flatMap((t, i) => {
				const m = /^(?:-[i0v]*u|--unset(?:=|$))(.*)$/s.exec(t);
				return m ? [m[1] || options[i + 1]] : [];
			});
			if (all) removed = GIT_PLACES;
			removed = removed.filter((name) => GIT_PLACES.includes(name));
		}
		if (!given.size && !removed.length) return ctx;
		const own = this.apart(ctx);
		for (const name of removed) own.state.exported.delete(name);
		for (const [name, values] of given) {
			own.state.vars.set(name, values);
			own.state.exported.add(name);
		}
		return own;
	}

	/** Keeps the text of `echo … > file` and `cat > file <<EOF`. */
	remember({ name, redirs, texts, upstream }) {
		if (!/^(echo|printf|cat|tee)$/.test(name)) return;
		const files = redirs
			.filter((r) => r.op.includes(">"))
			.flatMap((r) => r.targets);
		if (name === "tee") files.push(...texts);
		const said = [...saidText({ name, redirs, texts })];
		const text = [...said, ...upstream.flatMap(saidText)].join("\n");
		spend(text.length / 20); // copied, not read
		if (!text) return;
		for (const file of files) {
			const key = resolve("/", file);
			const before = this.scripts.get(key);
			this.scripts.set(key, before ? `${before}\n${text}` : text);
		}
	}

	/** Commands in a file with the text that an earlier part gave it. */
	runFile(path, ctx) {
		const file = resolve("/", path);
		if (!this.scripts.has(file) || this.running.has(file)) return [];
		this.running.add(file);
		const cmds = this.script(this.scripts.get(file), ctx);
		this.running.delete(file);
		return cmds;
	}

	/** The body of a function or an alias defined earlier in the command. */
	call(word, cmd, ctx) {
		const body = this.functions.get(word);
		if (!body || this.running.has(word)) return [];
		this.running.add(word);
		const cmds = Array.isArray(body)
			? this.run([...body, ...cmd.args], ctx)
			: this.node(body, { ...ctx, certain: false });
		this.running.delete(word);
		return cmds;
	}

	/** What a command changes for the next ones, and the commands it starts. */
	effects(cmd, ctx) {
		const { state } = ctx;
		const { name, args, texts } = cmd;
		// A script given as an argument reads what its own command would read.
		const stdin = { ...cmd, name: "cat", args: [], texts: [] };
		// `sudo sh -c '…'`: everything in the script runs under sudo.
		const sudo = cmd.sudo && isShellProgram(name);
		const inner = (text) => {
			spend(cmd.upstream.length);
			return this.script(text, {
				...this.apart(ctx),
				piped: [...cmd.upstream, stdin],
				sudo,
			});
		};
		const joined = (list) => list.map((a) => shellText(a.p)).join(" ");
		if (name === "cd" || name === "pushd") {
			this.changeDir(texts, state, name === "pushd");
		} else if (name === "popd") {
			state.cwd = state.dirs.pop() ?? state.cwd;
		} else if (/^(unset|read|mapfile|readarray|getopts)$/.test(name)) {
			for (const t of texts) if (/^\w+$/.test(t)) state.vars.set(t, [UNKNOWN]);
			if (name === "unset" && ctx.certain) {
				for (const t of texts) state.exported.delete(t);
			}
		} else if (name === "set") {
			// `set -a`: what is assigned from here on is exported.
			texts.forEach((t, i) => {
				const named = /^[-+]o$/.test(t) && texts[i + 1] === "allexport";
				if (named || /^[-+]\w*a/.test(t)) state.allExport = t[0] === "-";
			});
			// `set -- rm …; "$@"`: a command can be kept in its arguments.
			return this.startedBy(cmd, ctx, inner);
		} else if (name === "printf" && texts[0] === "-v") {
			state.vars.set(texts[1], [UNKNOWN]);
		} else if (name === "eval") {
			return this.script(texts.join(" "), ctx);
		} else if (name === "trap") {
			return inner(texts.find((t) => t !== "--") ?? "");
		} else if (name === "alias") {
			return texts.flatMap((t) => {
				const m = /^([^=]+)=(.+)$/s.exec(t);
				if (!m) return [];
				const words = m[2].trim().split(/\s+/);
				this.functions.set(
					m[1],
					words.map((w) => ({ p: escapePattern(w), subs: [], vars: [] })),
				);
				return inner(m[2]);
			});
		} else if (name === "ssh") {
			const rest = args.slice(skipOptions(args, "BbcDEeFIiJLlmOopQRSWw") + 1);
			// Without a command it runs what it reads.
			return rest.length ? inner(joined(rest)) : inputText(cmd).flatMap(inner);
		} else if (name === "watch") {
			const rest = args.slice(skipOptions(args, "nq"));
			const direct = texts.some((t) => /^(-\w*x\w*|--exec)$/.test(t));
			return direct ? this.run(rest, this.apart(ctx)) : inner(joined(rest));
		} else if (name === "at" || name === "batch") {
			return inputText(cmd).flatMap(inner);
		} else if (name === "find") {
			return this.findActions(cmd, ctx);
		} else if (name === "git") {
			return gitScripts(cmd).flatMap(inner);
		} else if (name === "source" || name === ".") {
			const said = args[0]?.subs.flatMap(saidText) ?? [];
			const read = texts[0] === "/dev/stdin" ? inputText(cmd) : [];
			return [
				...[...said, ...read].flatMap((text) => this.script(text, ctx)),
				...this.runFile(texts[0] ?? "", ctx),
			];
		} else if (isShellProgram(name)) {
			// `echo 'command' | xargs -I{} sh -c '{}'`
			const more = cmd.xargs ? cmd.upstream.flatMap(saidText) : [];
			const { file } = shellOperands(cmd);
			const files = [
				...(file ? [shellText(file.p)] : []),
				...cmd.redirs.flatMap((r) => (r.op === "<" ? r.targets : [])),
				...cmd.upstream.flatMap((c) => (c.name === "cat" ? c.texts : [])),
			];
			spend(files.length * 10);
			return [
				...[...shellInput(cmd), ...more].flatMap(inner),
				...files.flatMap((path) => this.runFile(path, this.apart(ctx))),
			];
		} else if (cmd.xargs && name.includes(UNKNOWN)) {
			return cmd.upstream.flatMap(saidText).flatMap(inner);
		} else if (!NAMES_ONLY.has(name)) {
			return this.startedBy(cmd, ctx, inner);
		}
		return [];
	}

	/** `docker exec app rm …`: a program that starts the one in its arguments. */
	startedBy({ name, args, texts, redirs, upstream }, ctx, inner) {
		// `… | parallel rm`: what it reads is added at the end, as with xargs.
		const feeds = LINE_FEEDERS.has(name);
		const quoted = RUNNERS.has(name)
			? texts
					.filter((t) => /\s/.test(t.trim()))
					.flatMap((t) => (feeds ? [t, `${t} ${UNKNOWN}`] : [t]))
			: [];
		const at = args.findIndex((a) => JUDGED.test(programName(a.p)));
		if (at < 0) return quoted.flatMap(inner);
		const command = args.slice(at);
		const own = { ...this.apart(ctx), sudo: false, xargs: false };
		const cmds = this.run(command, {
			...own,
			// Its own input counts where it is text; a download that a
			// program like `tee bash` reads is not run.
			redirs: redirs.filter((r) => r.op.startsWith("<<")),
			piped: upstream.filter((c) => saidText(c).length),
		});
		if (feeds) {
			const fed = [...command, { p: UNKNOWN, subs: [], vars: [] }];
			const reads = { ...own, xargs: true, redirs: [], piped: upstream };
			cmds.push(...this.run(fed, reads));
		}
		return [...quoted.flatMap(inner), ...cmds];
	}

	/** `cd` and `pushd`; into a directory that is not there they change nothing. */
	changeDir(texts, state, push) {
		spend(100);
		const to = texts.find((t) => t === "-" || !/^-./.test(t));
		const before = state.cwd;
		const next = to === "-" ? state.previous : resolve(before, to ?? homeDir());
		if (push) state.dirs.push(before);
		state.previous = before;
		if (isDirectory(next)) state.cwd = next;
		// From there on nobody knows where a relative path leads.
		if (isClosed(next)) state.unseen = true;
		else if (state.cwd === next && isAbsolute(to ?? homeDir()))
			state.unseen = false;
	}

	findActions({ args, texts, sudo }, ctx) {
		const cmds = [];
		for (let i = 0; i < args.length; i++) {
			if (!/^-(exec|ok)(dir)?$/i.test(texts[i])) continue;
			const from = i + 1;
			while (i < args.length && texts[i] !== ";" && texts[i] !== "+") i++;
			const command = args
				.slice(from, i)
				.map((arg) => ({ ...arg, p: arg.p.replace(/\\?\{\\?\}/g, UNKNOWN) }));
			cmds.push(...this.run(command, { ...this.apart(ctx), redirs: [], sudo }));
		}
		return cmds;
	}
}

/** False as well when it cannot be told: a loop of links, a name too long. */
function isDirectory(path) {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** Is it a directory, or something below one, that may not be entered? */
function isClosed(path) {
	try {
		if (statSync(path).isDirectory()) accessSync(path, fsConstants.X_OK);
		return false;
	} catch (e) {
		return e?.code === "EACCES" || e?.code === "EPERM";
	}
}

/**
 * Those of GIT_PLACES that are different for a program started here than for the
 * hook: the value (UNKNOWN when it cannot be told), or null for one taken away.
 */
function gitPlaces({ vars, exported }) {
	const env = {};
	for (const name of GIT_PLACES) {
		if (!exported.has(name)) {
			if (process.env[name] !== undefined) env[name] = null;
		} else if (vars.has(name)) {
			const values = vars.get(name);
			env[name] = values.length === 1 ? shellText(values[0]) : UNKNOWN;
		}
	}
	return env;
}

/** Shell commands in the arguments of git: aliases, foreach, filters. */
function gitScripts({ texts }) {
	const rest = (i) => {
		spend(texts.length - i);
		return texts.slice(i + 1).join(" ");
	};
	const words = new Set(texts);
	return texts.flatMap((t, i) => {
		const named = /^alias\./.test(texts[i - 1] ?? "");
		const alias = (named ? /^!(.+)$/s : /^alias\.[^=]*=!(.+)$/s).exec(t);
		if (alias) return [alias[1]];
		if (t === "foreach" && words.has("submodule")) {
			return [rest(i).replace(/^--\w+ /, "")];
		}
		if (t === "run" && words.has("bisect")) return [rest(i)];
		const option = /^--(?:[a-z]+-filter|exec)(?:=(.*))?$/s.exec(t);
		if (option) return [option[1] ?? texts[i + 1] ?? ""];
		if (t !== "-x" || !words.has("rebase")) return [];
		return [texts[i + 1] ?? ""];
	});
}

/** The `-c` string and the script operand of a shell, as argument objects. */
export function shellOperands({ name, args, texts }) {
	const named = name === "su" || name === "sg";
	const long = texts.findIndex((t) => t.startsWith("--command="));
	if (long >= 0) {
		const code = args[long];
		return { code: { ...code, p: code.p.slice("--command=".length) } };
	}
	const at = texts.findIndex((t) => /^(-\w*c\w*|--command)$/.test(t));
	const options = named ? args.length : skipOptions(args, "oO");
	if (at >= 0 && (named || at < options)) {
		const rest = args.slice(at + 1);
		return { code: rest[skipOptions(rest, "oO")] };
	}
	const reads = texts.slice(0, options).some((t) => /^-\w*s/.test(t));
	const file = named || reads ? undefined : args[options];
	const isStdin = file && /^(-|\/dev\/(stdin|fd\/0))$/.test(shellText(file.p));
	return { file: isStdin ? undefined : file };
}

/** What a command prints, where its own text says so. */
function saidText({ name, texts, redirs }) {
	if (/^(echo|printf|yes)$/.test(name)) {
		const said = texts.filter((t) => !/^-[neE]+$/.test(t));
		const text = said.join(" ").replace(/\\n/g, "\n");
		spend(text.length + texts.length);
		return [text];
	}
	spend(redirs.length + 1);
	// Here-documents and here-strings.
	return redirs.flatMap((r) => (r.op === "<<<" ? r.targets : (r.text ?? [])));
}

/** Text that reaches the standard input of a command. */
export const inputText = (cmd) => [
	...saidText({ ...cmd, name: "" }),
	...cmd.upstream.flatMap(saidText),
];

/** Text a shell program is certain to run: its `-c` string, or what it reads. */
function shellInput(cmd) {
	const { code, file } = shellOperands(cmd);
	if (code) return [shellText(code.p)];
	return file ? file.subs.flatMap(saidText) : inputText(cmd);
}

const homeDir = () => process.env.HOME || homedir();

/**
 * The programs a command line starts, in order. Each has its `name` (no
 * directory), its `args` as patterns with the commands of their substitutions,
 * the same arguments as plain `texts`, the directory it starts in (`cwd`, and
 * `unseen` when that cannot be told), what it gets of GIT_PLACES (`env`), its
 * redirections, what is piped into it (`upstream`), and whether it runs through
 * sudo or xargs. Throws for a command that is nested too deeply or too long.
 * @param {string} command
 * @param {string} cwd  directory the command starts in
 * @param {object} env  `env` of the command that starts this one
 */
export function analyzeCommand(command, cwd, env = {}) {
	startClock();
	const given = Object.entries(env).filter(([, value]) => value !== null);
	const inherited = GIT_PLACES.filter(
		(name) => process.env[name] !== undefined && env[name] !== null,
	);
	const state = {
		cwd,
		previous: cwd,
		dirs: [],
		vars: new Map(given.map(([name, v]) => [name, [escapePattern(v)]])),
		exported: new Set([...inherited, ...given.map(([name]) => name)]),
		allExport: false,
		unseen: false,
	};
	const ctx = { state, piped: [], certain: true };
	return new ShellWalker().script(String(command), ctx);
}

const GIT_WITH_VALUE =
	/^(-c|--namespace|--config-env|--super-prefix|--attr-source)$/;

/**
 * Reads a `git` command: the subcommand, its arguments, and the directory it
 * works in after `-C` and `--git-dir`. One that does not exist or cannot be told
 * is ignored: judge the repository at hand rather than guess. `settings` are the
 * `name=value` given with -c. Null for any other program.
 *
 * `place` is there when the command itself says where git has to look, with a
 * variable or an option: what gitAnswer() needs to ask git the same way. `unsure`
 * says that nobody can tell where it looks.
 */
export function gitCall({ name, args, texts, cwd, env: given, unseen }) {
	if (name !== "git") return null;
	let dir = cwd;
	let at = cwd; // where git runs; --git-dir does not change it
	let lost = Boolean(unseen);
	const env = { ...given };
	let i = 0;
	const settings = [];
	for (; i < texts.length && texts[i].startsWith("-"); i++) {
		spend(dir.length + 100);
		const [, long, attached] =
			/^--(git-dir|work-tree)(?:=(.*))?$/s.exec(texts[i]) ?? [];
		if (long) {
			const value = attached ?? texts[++i] ?? "";
			if (long === "git-dir") dir = resolve(dir, value);
			env[long === "git-dir" ? "GIT_DIR" : "GIT_WORK_TREE"] = value;
		} else if (texts[i] === "-C") {
			const value = texts[++i] ?? "";
			dir = resolve(dir, value);
			at = resolve(at, value);
			if (isAbsolute(value)) lost = false;
		} else if (texts[i] === "--bare") {
			// The directory is the repository, unless GIT_DIR says otherwise.
			const set = env.GIT_DIR ?? (env.GIT_DIR !== null && process.env.GIT_DIR);
			if (!set) env.GIT_DIR = at;
		} else if (GIT_WITH_VALUE.test(texts[i])) {
			if (texts[i] === "-c") settings.push(texts[i + 1] ?? "");
			i++;
		}
	}
	const values = Object.values(env);
	const moved = values.length > 0;
	const known = existsSync(at);
	return {
		settings,
		sub: texts[i] ?? "",
		args: args.slice(i + 1),
		texts: texts.slice(i + 1),
		dir: existsSync(dir) ? dir : cwd,
		place: moved ? { dir: known ? at : cwd, env } : null,
		unsure:
			lost ||
			isClosed(at) ||
			(moved && !known) ||
			values.some((value) => value?.includes(UNKNOWN)),
	};
}

/** Where to ask git about a call: as the command does, if it says so itself. */
const placeOf = ({ dir, place, unsure }) => (place && !unsure ? place : dir);

// An alias under the name of one of these is ignored by git, and most git
// commands are one of them, so no process has to be started to look.
const GIT_COMMANDS = new Set(
	(
		"add am annotate apply archive backfill bisect blame branch " +
		"bugreport bundle cat-file check-attr check-ignore check-mailmap " +
		"check-ref-format checkout checkout-index cherry cherry-pick citool " +
		"clean clone column commit commit-graph commit-tree config " +
		"count-objects credential daemon describe diagnose diff diff-files " +
		"diff-index diff-tree difftool fast-export fast-import fetch " +
		"fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo " +
		"format-patch fsck gc grep gui hash-object help hook index-pack " +
		"init instaweb interpret-trailers log ls-files ls-remote ls-tree " +
		"mailinfo mailsplit maintenance merge merge-base merge-file " +
		"merge-index merge-tree mergetool mktag mktree multi-pack-index mv " +
		"name-rev notes pack-objects pack-refs patch-id prune pull push " +
		"range-diff read-tree rebase receive-pack reflog remote repack " +
		"replace request-pull rerere reset restore rev-list rev-parse " +
		"revert rm send-email send-pack shortlog show show-branch " +
		"show-index show-ref sparse-checkout stage stash status stripspace " +
		"submodule switch symbolic-ref tag unpack-objects update-index " +
		"update-ref var verify-commit verify-pack verify-tag version " +
		"whatchanged worktree write-tree"
	).split(" "),
);
const MAX_ALIASES = 5; // that lead to one another

/** The alias `name` in the configuration git reads at `place`, or "". */
function configuredAlias(place, name) {
	const value = askGit(place, "config", "--get", `alias.${name}`);
	return value === NO_ANSWER ? "" : value;
}

/**
 * The commands a git call stands for when its subcommand is an alias, from `-c`
 * on the same line or from the configuration, as analyzeCommand() gives them.
 * `written` is false when the alias was not in the command itself.
 */
export function aliasCommands(call, depth = 0) {
	const { sub, texts, dir, place, settings } = call;
	if (depth >= MAX_ALIASES || GIT_COMMANDS.has(sub)) return [];
	if (!/^[A-Za-z0-9][\w.-]*$/.test(sub)) return [];
	const own = settings.findLast((s) =>
		s.toLowerCase().startsWith(`alias.${sub.toLowerCase()}=`),
	);
	const value =
		own?.slice(sub.length + 7) ?? configuredAlias(placeOf(call), sub);
	if (!value) return [];
	// The command behind an alias looks where the alias was told to.
	const cmds = place
		? expandedAlias(value, texts, place.dir, place.env)
		: expandedAlias(value, texts, dir);
	return cmds.flatMap((cmd) => {
		const next = gitCall(cmd);
		if (!next) return [{ cmd, written: own !== undefined }];
		const inherited = { ...next, settings: [...settings, ...next.settings] };
		return [
			{ cmd, written: own !== undefined },
			...aliasCommands(inherited, depth + 1),
		];
	});
}

/** The commands of an alias with this value: `!` starts a shell command. */
export function expandedAlias(value, texts, dir, env) {
	const quoted = texts.map((t) => ` '${t.replaceAll("'", "'\\''")}'`).join("");
	const text = value.startsWith("!") ? value.slice(1) : `git ${value}`;
	return analyzeCommand(text + quoted, dir, env);
}

const repositories = new Map(); // directory -> top level of its repository

/**
 * The name under which the branch of the repository `dir` is in is kept: its top
 * level as git gives it, or `dir` when git gives none. NO_ANSWER when git did not
 * answer; two directories with that name need not be in the same repository.
 */
export function repositoryOf(dir) {
	if (!repositories.has(dir)) {
		const top = askGit(dir, "rev-parse", "--show-toplevel");
		repositories.set(dir, top || dir);
	}
	return repositories.get(dir);
}

/**
 * What the guards get from a git that was out of time or ended by a signal, and
 * for a command that works in a place nobody can tell (NO_PLACE). No branch has
 * these names; a guard that needs the answer for a refusal refuses.
 */
export const NO_ANSWER = `${UNKNOWN}(git)`;
export const NO_PLACE = `${UNKNOWN}(place)`;
export const isUnknownBranch = (name) =>
	name === NO_ANSWER || name === NO_PLACE;

// The longest each guard can take, of the 30 s it is registered with: 3 s on the
// clock (MAX_MS, which stands still while git runs), 5 s for all its questions to
// git together and 1.5 s for the project root, 9.5 s in all. The branch may take
// what is left of the 5 s, any other question half of them at most.
const ANSWER_MS = BRANCH_MS / 2;
let gitTime = BRANCH_MS;
const answers = new Map();

/**
 * One question to git, asked once. `place` is a directory, or the `place` of a
 * gitCall(): a directory with the variables the command gives git.
 */
const questionOf = (place, args) =>
	JSON.stringify(
		typeof place === "string" ? [place, args] : [place.dir, args, place.env],
	);

function answerOf(place, args) {
	const key = questionOf(place, args);
	if (!answers.has(key)) {
		const { dir, env } = typeof place === "string" ? { dir: place } : place;
		const changes =
			env &&
			Object.fromEntries(
				Object.entries(env).map(([name, value]) => [name, value ?? undefined]),
			);
		const left = Math.floor(gitTime);
		const limit = args[0] === "branch" ? left : Math.min(left, ANSWER_MS);
		const started = performance.now();
		const answer =
			limit > 0
				? runGit(dir, args, limit, changes)
				: { text: "", silent: true, failed: true };
		const took = performance.now() - started;
		gitTime -= took;
		if (budget.until) budget.until += took;
		answers.set(key, answer);
	}
	return answers.get(key);
}

/** The answer of git for the guards; or NO_ANSWER. */
export function gitAnswer(place, ...args) {
	const { text, silent } = answerOf(place, args);
	return silent ? NO_ANSWER : text;
}

/** gitAnswer() for the second stage, where it counts as work. */
export function askGit(place, ...args) {
	if (!answers.has(questionOf(place, args))) spend(GIT_COST);
	return gitAnswer(place, ...args);
}

/**
 * The branch in the place a gitCall() names itself. NO_PLACE when git finds no
 * repository there: an earlier part of the command may still create it.
 */
export function branchInPlace({ dir, place }) {
	const args = ["branch", "--show-current"];
	// `--git-dir=x/.git` was already asked for as a directory.
	const named = resolve(place.dir, place.env.GIT_DIR ?? "");
	if (named === dir && isGitDir(dir) && !existsSync(join(dir, ".git"))) {
		const branch = askGit(dir, ...args);
		if (branch) return branch;
	}
	const branch = askGit(place, ...args);
	return answerOf(place, args).failed && branch === "" ? NO_PLACE : branch;
}

/** Branches no push may delete, overwrite or, for the first three, bypass. */
export const isProtectedBranch = (name) =>
	/^(main|master|production|release\/.*)$/s.test(name);

/**
 * The branch a `git switch`/`git checkout` moves to: `name`, and whether it is
 * created there. Null when the command moves to none.
 */
export function switchTarget({ sub, texts }) {
	if (sub !== "switch" && sub !== "checkout") return null;
	const long = /^--(create|force-create|orphan)(?:=(.*))?$/;
	const short = sub === "switch" ? /^-\w*?[cC](.*)$/ : /^-\w*?[bB](.*)$/;
	for (let i = 0; i < texts.length; i++) {
		if (texts[i] === "--") return null;
		if (/^(-d|--detach)$/.test(texts[i])) return { name: "", created: true };
		const m = long.exec(texts[i]);
		const value = m ? m[2] : short.exec(texts[i])?.[1];
		if (value !== undefined || m) {
			return { name: value || (texts[i + 1] ?? ""), created: true };
		}
		if (texts[i] === "-" || !texts[i].startsWith("-")) {
			// `git checkout <commit> <path>…` restores files.
			const paths = texts
				.slice(i + 1)
				.some((t) => !/^-./.test(t) || t === "--");
			const restores = paths && sub === "checkout";
			return restores ? null : { name: texts[i], created: false };
		}
	}
	return null;
}

/**
 * What a `git push` does to the branches at the other end.
 *
 * `updates` has one entry per destination branch: `dst` (UNKNOWN for a name
 * that cannot be told, "*" for every branch), `src` (the branch or revision
 * that goes there, "" for a deletion), `force` and `remove`. `plainForce` says
 * that the push overwrites without the check --force-with-lease makes.
 * @param {string[]} texts  arguments after `push`
 * @param {string} current  the branch that is checked out
 */
export function pushPlan(texts, current) {
	let plain = false;
	let lease = false;
	let remove = false;
	let every = false;
	let mirror = false;
	let tagsOnly = false;
	const operands = [];
	for (let i = 0; i < texts.length; i++) {
		const t = texts[i];
		if (t === "--") {
			operands.push(...texts.slice(i + 1));
			break;
		}
		if (t.startsWith("--")) {
			if (t === "--force") plain = true;
			else if (t === "--no-force") plain = false;
			else if (t === "--no-force-with-lease") lease = false;
			// git accepts a long option cut short where it stays unambiguous.
			else if (/^--force-w/.test(t)) lease = true;
			else if (/^--de/.test(t)) remove = true;
			else if (/^--(al|b)/.test(t)) every = true;
			else if (/^--m/.test(t)) mirror = true;
			else if (t === "--tags") tagsOnly = true;
			else if (/^--(push-option|repo|receive-pack|exec)$/.test(t)) i++;
		} else if (/^-./.test(t)) {
			const option = t.indexOf("o"); // `-o` takes a value
			const flags = option < 0 ? t : t.slice(0, option);
			if (flags.includes("f")) plain = true;
			if (flags.includes("d")) remove = true;
			if (option === t.length - 1) i++;
		} else operands.push(t);
	}
	const force = plain || lease;
	const branch = (ref) =>
		ref === "HEAD" || ref === "@"
			? current
			: ref.replace(/^(refs\/)?heads\//, "");
	const updates = [];
	const refspecs = operands.slice(1);
	for (let i = 0; i < refspecs.length; i++) {
		if (refspecs[i] === "tag") {
			i++; // `tag v1` names a tag
			continue;
		}
		if (refspecs[i].startsWith("^")) continue;
		const plus = refspecs[i].startsWith("+");
		const spec = plus ? refspecs[i].slice(1) : refspecs[i];
		if (plus) plain = true;
		const colon = spec.indexOf(":");
		const src = colon < 0 ? spec : spec.slice(0, colon);
		let dst = colon < 0 ? spec : spec.slice(colon + 1) || src;
		if (spec === ":" || dst.includes("*")) dst = "*";
		if (/^refs\/(?!heads\/)/.test(dst)) continue;
		updates.push({
			dst: dst === "*" ? "*" : branch(dst),
			src: spec === ":" ? "*" : branch(src),
			force: force || plus,
			remove: remove || (colon === 0 && spec !== ":"),
		});
	}
	if (every || mirror) {
		updates.push({
			dst: "*",
			src: "*",
			force: force || mirror,
			remove: mirror,
		});
	} else if (!refspecs.length && !tagsOnly) {
		updates.push({ dst: current, src: current, force, remove });
	}
	return { updates, plainForce: plain || mirror };
}

// ─── Writes under <project>/.claude: never through a link ───
//
// A project can carry symbolic links (git stores them), and hooks run before
// anyone has looked at the checkout. A write, truncate or delete that goes
// through a link lands on whatever the link names: another directory of the
// user's, a file outside the project. So before a hook changes anything under
// .claude, every directory from .claude down to the target has to be a real
// directory and the target itself absent or a regular file. Where that does
// not hold, that one action is skipped and the hook carries on. Reads are not
// covered, except for the log files this module rewrites.

// Not defined on Windows; there the lstat checks below are all there is.
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;

/** lstat (the entry itself, never what a link names), or null if it fails. */
function lstatOrNull(path) {
	try {
		return lstatSync(path);
	} catch {
		return null;
	}
}

function closeQuietly(fd) {
	if (fd === undefined) return;
	try {
		closeSync(fd);
	} catch {
		/* no-op */
	}
}

/**
 * The directories that have to be real before anything is changed in `dir`,
 * outermost first: every level from the nearest `.claude` in the path down to
 * `dir`. The path is all there is to go by (lib/ passes directories of other
 * projects). One that does not run through a `.claude` has nothing to anchor
 * on, and only `dir` itself is checked.
 */
function levelsFromClaude(dir) {
	const full = resolve(dir);
	const levels = [];
	for (let p = full; ; p = dirname(p)) {
		levels.unshift(p);
		if (basename(p) === ".claude") return levels;
		if (dirname(p) === p) return [full];
	}
}

/**
 * True when `dir`, and every directory from `.claude` down to it, is a real
 * directory (lstat: a link to a directory does not count). With `create`,
 * missing levels are made one at a time below levels already checked, so
 * nothing is created through a link. Never throws.
 */
export function linkFreeDir(dir, { create = false } = {}) {
	try {
		for (const level of levelsFromClaude(dir)) {
			let st = lstatOrNull(level);
			if (!st && create) {
				try {
					// `recursive` only has an effect above .claude and for a path
					// without one: the `mkdir -p` these helpers always did there.
					mkdirSync(level, { recursive: true });
				} catch {
					/* the lstat below decides */
				}
				st = lstatOrNull(level);
			}
			if (!st?.isDirectory()) return false;
		}
		return true;
	} catch {
		return false;
	}
}

/**
 * True when `file` may be created, written, replaced or removed: its
 * directory passes linkFreeDir() and the entry itself is absent or a regular
 * file. A link (dangling or not), a directory or a special file is not.
 */
export function linkFreeFile(file, { create = false } = {}) {
	if (!linkFreeDir(dirname(file), { create })) return false;
	const st = lstatOrNull(file);
	return !st || st.isFile();
}

/**
 * Write `text` to `file` under the rule above, replacing the content or, with
 * `append`, adding to it. Missing directories are created. Returns whether it
 * was written. Never throws.
 */
export function writeLinkFree(file, text, { append = false } = {}) {
	if (!linkFreeFile(file, { create: true })) return false;
	let fd;
	try {
		// O_NOFOLLOW has the kernel refuse a link at the last step, so one put
		// there after the check above is not written through either.
		fd = openSync(
			file,
			fsConstants.O_WRONLY |
				fsConstants.O_CREAT |
				(append ? fsConstants.O_APPEND : fsConstants.O_TRUNC) |
				O_NOFOLLOW,
			0o666,
		);
		writeFileSync(fd, text, "utf-8");
		return true;
	} catch {
		return false;
	} finally {
		closeQuietly(fd);
	}
}

/**
 * Remove `file` when it is a regular file reached through real directories.
 * Returns whether it was removed. Never throws.
 */
export function removeLinkFree(file) {
	try {
		if (!linkFreeDir(dirname(file))) return false;
		if (!lstatOrNull(file)?.isFile()) return false;
		unlinkSync(file);
		return true;
	} catch {
		return false;
	}
}

/**
 * Text of `file` when it is a regular file reached through real directories,
 * else null. For the logs below: what is counted or rewritten is the log
 * itself, never the file a link names.
 */
function readLinkFree(file) {
	if (!linkFreeDir(dirname(file))) return null;
	if (!lstatOrNull(file)?.isFile()) return null;
	let fd;
	try {
		fd = openSync(file, fsConstants.O_RDONLY | O_NOFOLLOW);
		return readFileSync(fd, "utf-8");
	} catch {
		return null;
	} finally {
		closeQuietly(fd);
	}
}

/**
 * Keep a runtime directory out of version control by dropping a self-ignoring
 * .gitignore into it ("*" also matches the .gitignore itself, so the directory
 * disappears from `git status` entirely). Logs record commands and file
 * paths, backups hold copies of edited files; neither belongs in a commit and
 * a project is not guaranteed to ignore them. Never overwrites an existing
 * file, and writes only into a real directory (see linkFreeDir). Fails
 * silently.
 */
export function ignoreRuntimeDir(dir) {
	if (!linkFreeDir(dir, { create: true })) return;
	const file = join(dir, ".gitignore");
	// Whatever is at that name stays: the project's own file, or a link.
	if (lstatOrNull(file)) return;
	try {
		writeFileSync(
			file,
			"# Created by badi: local runtime data, not for version control.\n*\n",
			{ encoding: "utf-8", flag: "wx" },
		);
	} catch {
		/* no-op */
	}
}

/**
 * Returns the path of a log file, creating the log directory if missing. The
 * path is returned either way: where .claude or .claude/logs is not a real
 * directory nothing is created, and appendLog()/truncateLog() decline it.
 */
export function logPath(filename) {
	const dir = join(projectRoot(), ".claude", "logs");
	ignoreRuntimeDir(dir);
	return join(dir, filename);
}

const MAX_LOG_LINE = 2000; // characters
const LOG_ESCAPES = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

/**
 * One line for a log: control and formatting characters become visible escapes
 * (valid in JSON as well), so that a path, a command or a file name cannot put
 * an entry of its own into the log or steer the terminal that shows it.
 */
export function logText(text, max = MAX_LOG_LINE) {
	const all = String(text ?? "");
	const line = all
		.slice(0, max)
		.replace(
			/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
			(c) =>
				LOG_ESCAPES[c] ??
				Array.from(
					{ length: c.length },
					(_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`,
				).join(""),
		);
	if (all.length <= max && line.length <= max) return line;
	const mark = ` [cut, ${all.length} characters]`;
	return line.slice(0, max - mark.length) + mark;
}

/**
 * Append a line to the log file (automatic newline): one line, whatever is in
 * `line`, and not longer than MAX_LOG_LINE unless it is JSON. Never through a
 * link (see writeLinkFree). Fail silently on error.
 */
export function appendLog(file, line) {
	const max = file.endsWith(".jsonl") ? Number.POSITIVE_INFINITY : undefined;
	writeLinkFree(file, `${logText(line, max)}\n`, { append: true });
}

/**
 * Standard format for the incident log:
 * `- \`<timestamp>\` | <prefix> | <severity> | <message>`
 */
export function incidentLine(prefix, severity, message) {
	return `- \`${timestamp()}\` | ${prefix} | ${severity} | ${message}`;
}

/**
 * Write a decision JSON response (stdout) — sent to Claude Code.
 *
 * { decision: "block" | "allow", reason: string }
 */
export function writeDecision(decision, reason) {
	process.stdout.write(`${JSON.stringify({ decision, reason })}\n`);
}

/**
 * Hook output: write additionalContext for the event the hook is wired to.
 * `hookEventName` has to name that event — a SessionStart hook that reports
 * "UserPromptSubmit" is answering for the wrong event.
 */
export function writeContextInjection(text, eventName = "UserPromptSubmit") {
	process.stdout.write(
		`${JSON.stringify({
			hookSpecificOutput: {
				hookEventName: eventName,
				additionalContext: text,
			},
		})}\n`,
	);
}

/**
 * Return the file line count. 0 if missing, and 0 for anything that is not a
 * regular file reached through real directories (see readLinkFree).
 * Normalizes CRLF/LF; a trailing empty line is not counted (finding #5).
 */
export function lineCount(file) {
	const content = readLinkFree(file);
	if (!content) return 0;
	const matches = content.match(/\n/g);
	const newlines = matches ? matches.length : 0;
	// If the last character is \n, line count = \n count
	// Otherwise the last line adds +1
	return content.endsWith("\n") ? newlines : newlines + 1;
}

/**
 * Truncate a log file to the last N lines once it has more than `maxLines` lines
 * or `maxBytes` bytes; what is kept is at most half of `maxBytes`, in whole
 * lines. Atomic: write to a tmp file, then rename. No partial write during a
 * crash (finding #4). A log that is a link, or that sits behind one, is neither
 * read nor replaced.
 */
export function truncateLog(file, maxLines, keepLines, maxBytes = 1_000_000) {
	const content = readLinkFree(file);
	if (content === null) return false;
	const lines = content.split("\n");
	const tooBig = Buffer.byteLength(content) > maxBytes;
	if (lines.length <= maxLines && !tooBig) return false;
	const last = lines.slice(-keepLines);
	let bytes = 0;
	let from = last.length;
	while (from > 0) {
		bytes += Buffer.byteLength(last[from - 1]) + 1;
		if (bytes > maxBytes / 2) break;
		from--;
	}
	const kept = last.slice(from).join("\n");
	// A name nobody can have prepared, created exclusively: an entry already
	// there (a link included) is never written through.
	const tmp = `${file}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
	try {
		writeFileSync(tmp, kept, { encoding: "utf-8", flag: "wx" });
	} catch {
		return false;
	}
	try {
		// rename() would swap out a link put at `file` since it was read.
		if (!lstatSync(file).isFile()) throw new Error("not a regular file");
		renameSync(tmp, file);
		return true;
	} catch {
		try {
			unlinkSync(tmp);
		} catch {
			/* no-op */
		}
		return false;
	}
}

/**
 * Take the first N characters of a string + turn newlines into spaces.
 */
export function shorten(str, max = 200) {
	return String(str || "")
		.replace(/[\r\n]+/g, " ")
		.slice(0, max);
}

/**
 * True if the file was last modified N+ days ago. mtime-based.
 */
export function olderThan(filePath, days) {
	try {
		const ms = Date.now() - statSync(filePath).mtimeMs;
		return ms > days * 86400 * 1000;
	} catch {
		return false;
	}
}

/**
 * Is the command on PATH? Pure PATH probe — instead of the shell built-in
 * 'command -v' (not executable on Linux, finding #2).
 *
 * Windows: PATHEXT (.exe/.cmd/.bat) + PATH; Unix: PATH.
 * Identical to lib/platform.js commandExists.
 */
export function commandAvailable(cmd) {
	const isWindows = process.platform === "win32";
	const PATH = process.env.PATH || process.env.Path || "";
	const sep = isWindows ? ";" : ":";
	const exts = isWindows
		? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";")
		: [""];
	for (const dir of PATH.split(sep)) {
		if (!dir) continue;
		for (const ext of exts) {
			const candidate = `${dir}${isWindows ? "\\" : "/"}${cmd}${ext}`;
			if (existsSync(candidate)) return true;
		}
	}
	return false;
}

/**
 * XDG_CONFIG_HOME-aware config directory. The standard path on Linux/Mac/
 * Windows (finding #10). Falls back to homedir/.config when the env is unset
 * or not an absolute path: the XDG specification calls a relative value
 * invalid and says to ignore it, and resolved against the working directory
 * it would put the config inside whatever project the hook runs in.
 */
export function configDir(app) {
	const xdg = process.env.XDG_CONFIG_HOME;
	const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
	return join(base, app);
}

// ─── Isolated dependency audit ───
//
// `npm|yarn|pnpm audit` must not run inside the project. A package manager
// executes or obeys files it finds there: yarn runs the script named by
// `yarn-path` (.yarnrc) or `yarnPath` (.yarnrc.yml), pnpm loads
// .pnpmfile.cjs, and a manifest can ask for another package-manager version or
// plugin to be fetched and run. In a repository that arrived from somewhere
// else, that is code execution at session start, before the user has decided
// to run anything from it.
//
// So the audit runs in an empty directory of its own that holds only the lockfile
// and manifests reduced to their dependency fields. No project configuration
// is forwarded: one .npmrc line is enough to load a script (a bare carriage
// return hides `pnpmfile=` behind any allowed key) or to choose the host that
// receives the request together with the credentials sent along. The project's
// .npmrc, .yarnrc and pnpm-workspace.yaml are read for one purpose only, to
// decide whether the audit may run at all.

const AUDIT_LOCKFILES = {
	npm: "package-lock.json",
	yarn: "yarn.lock",
	pnpm: "pnpm-lock.yaml",
};
const AUDIT_DEP_FIELDS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
];
const AUDIT_MAX_WORKSPACES = 300;
const AUDIT_MAX_DEPTH = 8;
const AUDIT_MAX_PATTERNS = 64;
const AUDIT_MAX_SEGMENTS = 8;
const AUDIT_MAX_PATTERN_LENGTH = 1024;
const AUDIT_VISIT_BUDGET = 20_000;
const AUDIT_MAX_LOCK_BYTES = 64 * 1024 * 1024;
const AUDIT_MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const AUDIT_MAX_RC_BYTES = 64 * 1024;
const AUDIT_DIR_PREFIX = "badi-audit-";
const AUDIT_STALE_MS = 3600 * 1000;
// Both serve the public registry's data. A project that names one of them
// asks for nothing the isolated run does not do anyway.
const AUDIT_PUBLIC_REGISTRIES = new Set([
	"registry.npmjs.org",
	"registry.yarnpkg.com",
]);

/**
 * Bytes of `file` when it is a regular file of at most `maxBytes`, else null.
 * lstat, never stat: a link is not followed, wherever it leads.
 */
export function readRegularFile(file, maxBytes) {
	try {
		const st = lstatSync(file);
		if (!st.isFile() || st.size > maxBytes) return null;
		const data = readFileSync(file);
		return data.length > maxBytes ? null : data;
	} catch {
		return null;
	}
}

function isRegularFile(p) {
	try {
		return lstatSync(p).isFile();
	} catch {
		return false;
	}
}

function isRealDir(p) {
	try {
		return lstatSync(p).isDirectory();
	} catch {
		return false;
	}
}

function stringMap(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const out = {};
	for (const [k, v] of Object.entries(value)) {
		if (typeof v === "string") out[k] = v;
	}
	return Object.keys(out).length ? out : null;
}

/**
 * One printable line. Reasons carry text from the project and from the tool's
 * output into logs and terminals, so control and formatting characters go.
 */
function cleanAuditText(text, max = 400) {
	return String(text ?? "")
		.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

/** The lockfile's bytes, or the reason it cannot be audited. */
function readAuditLock(root, lockName) {
	const file = join(root, lockName);
	let st;
	try {
		st = lstatSync(file);
	} catch {
		return { reason: `${lockName} was not found` };
	}
	if (!st.isFile()) {
		return {
			reason: `${lockName} is not a regular file (a link or special file is never followed)`,
		};
	}
	if (st.size > AUDIT_MAX_LOCK_BYTES) {
		return { reason: `${lockName} is larger than 64 MiB` };
	}
	try {
		return { bytes: readFileSync(file) };
	} catch (e) {
		return { reason: `${lockName} could not be read (${e?.code || "error"})` };
	}
}

/**
 * Which lockfile an audit of `root` is about: the first one present, in the
 * order npm, yarn, pnpm. Presence is by lstat, so a lockfile that is a link is
 * reported with a `reason` instead of being followed, hashed or passed over.
 * Returns null when there is no lockfile, else { manager, lockName, lockHash }
 * or { manager, lockName, reason }.
 */
export function auditTarget(root) {
	for (const [manager, lockName] of Object.entries(AUDIT_LOCKFILES)) {
		try {
			lstatSync(join(root, lockName));
		} catch {
			continue;
		}
		const lock = readAuditLock(root, lockName);
		if (lock.reason) return { manager, lockName, reason: lock.reason };
		return {
			manager,
			lockName,
			lockHash: createHash("sha256").update(lock.bytes).digest("hex"),
		};
	}
	return null;
}

function unquote(value) {
	const v = value.trim();
	const q = v[0];
	return v.length >= 2 && (q === '"' || q === "'") && v.endsWith(q)
		? v.slice(1, -1)
		: v;
}

// A bare carriage return ends a line for npm, pnpm and yarn alike, so it has
// to end one here too: otherwise `x=1<CR>registry=...` is one harmless line to
// this check and a registry setting to the tool.
const RC_LINE_BREAK = /[\r\n]+/;

/**
 * Every value a project .npmrc gives the default registry (ini `registry=`).
 * A key with an environment reference counts as one: what it names is only
 * known once the tool has expanded it.
 */
function npmrcRegistries(text) {
	const values = [];
	for (const raw of text.split(RC_LINE_BREAK)) {
		const line = raw.trim();
		if (!line || line[0] === ";" || line[0] === "#") continue;
		const eq = line.indexOf("=");
		const key = unquote(eq === -1 ? line : line.slice(0, eq));
		// `registry[]=` is the ini spelling of a list under the same key.
		const named = key === "registry" || key === "registry[]";
		if (!named && !key.includes("${")) continue;
		values.push(named && eq !== -1 ? unquote(line.slice(eq + 1)) : "");
	}
	return values;
}

/**
 * Every value a project .yarnrc gives the default registry. yarn classic
 * accepts `registry "url"`, `registry: "url"`, a quoted key, and `--registry`
 * or `--<command>.registry` (rc lines that become command-line flags).
 */
function yarnrcRegistries(text) {
	const values = [];
	for (const raw of text.split(RC_LINE_BREAK)) {
		const m = raw
			.trim()
			.match(
				/^(?:"(?:--(?:[\w-]+\.)?)?registry"|(?:--(?:[\w-]+\.)?)?registry)(?:\s*:\s*|\s+|$)(.*)$/,
			);
		if (m) values.push(unquote(m[1]));
	}
	return values;
}

/**
 * True when a pnpm-workspace.yaml sets a registry at its top level (pnpm 10
 * reads `registries: default:` from there). A line scan, not a YAML parser: a
 * top level written in a form it cannot read counts as setting one.
 */
function pnpmWorkspaceSetsRegistry(text) {
	let top = -1;
	for (const raw of text.replace(/^\uFEFF/, "").split(RC_LINE_BREAK)) {
		const line = raw.trim().replace(/^---(?:\s+|$)/, "");
		if (!line || line[0] === "#" || line[0] === "%") continue;
		const indent = raw.search(/\S/);
		if (top === -1) top = indent;
		if (indent > top) continue;
		// An anchor or a tag can stand in front of a key.
		const key = line.replace(/^(?:[&!]\S*\s+)+/, "");
		if (/^(["']?)registr(?:y|ies)\1\s*(?::|$)/.test(key)) return true;
		// Flow mapping, explicit key, merge key, escapes in a quoted key.
		if (/^(?:\{|\?|<<|"[^"]*\\)/.test(key)) return true;
	}
	return false;
}

/** The host of a registry setting for a log line; the project wrote it. */
function describeRegistry(host) {
	if (!host) return "a value that is not a plain URL";
	return /^[a-z0-9.-]+$/.test(host)
		? `"${host.slice(0, 80)}"`
		: "a host that is not a plain name";
}

/**
 * Why the project's registry setting rules the audit out, or "".
 *
 * The isolated run forwards no project configuration, so its request goes to
 * the user's own default registry. For a project that points the default
 * registry somewhere else, that would send its package names to a registry it
 * did not choose, and forwarding the setting instead is the hole this
 * isolation closes. Neither is acceptable, so such a project is not audited.
 * Scoped registries and auth lines change nothing about the bulk request and
 * are simply left behind.
 */
function projectRegistryReason(root, manager) {
	const because = (what) =>
		`the project ${what}, and project ` +
		"registry settings are not forwarded to the isolated audit; " +
		`run \`${manager} audit\` in the project yourself if you trust its configuration`;
	const read = (name) =>
		readRegularFile(join(root, name), AUDIT_MAX_RC_BYTES)?.toString("utf-8") ??
		"";
	const sources = [[".npmrc", npmrcRegistries]];
	if (manager === "yarn") sources.push([".yarnrc", yarnrcRegistries]);
	for (const [name, parse] of sources) {
		for (const value of parse(read(name))) {
			let host = "";
			try {
				host = new URL(value).hostname.toLowerCase();
			} catch {
				/* not a URL: reported below without echoing it */
			}
			if (AUDIT_PUBLIC_REGISTRIES.has(host)) continue;
			return because(
				`${name} sets the default registry to ${describeRegistry(host)}`,
			);
		}
	}
	if (
		manager === "pnpm" &&
		pnpmWorkspaceSetsRegistry(read("pnpm-workspace.yaml"))
	) {
		return because(
			"pnpm-workspace.yaml has registry settings, which can change the default registry",
		);
	}
	return "";
}

/** yarn classic writes this marker; later yarn versions use another format. */
function isYarnV1Lock(text) {
	let seen = 0;
	for (const line of text.slice(0, 4096).split(/\r?\n/)) {
		if (!line.trim()) continue;
		if (line.includes("# yarn lockfile v1")) return true;
		if (++seen >= 5) break;
	}
	return false;
}

/** A version, range or tag: nothing that names a host, a repository or a path. */
function isRegistrySpec(spec) {
	return !/[:/\\]/.test(spec);
}

/** A version semver accepts as it stands, so that `version` satisfies itself. */
function isPlainVersion(version) {
	const id = "(?:0|[1-9]\\d{0,8}|\\d*[A-Za-z-][\\dA-Za-z-]*)";
	const number = "(?:0|[1-9]\\d{0,8})";
	return (
		typeof version === "string" &&
		version.length <= 100 &&
		new RegExp(
			`^${number}\\.${number}\\.${number}(?:-${id}(?:\\.${id})*)?$`,
		).test(version)
	);
}

/**
 * A yarn pattern ("name@spec") that only a registry can answer. `npm:` is the
 * one prefix allowed: an alias, `npm:name@range`.
 */
function isRegistryPattern(pattern) {
	const at = pattern.indexOf("@", 1);
	const name = at === -1 ? pattern : pattern.slice(0, at);
	const spec = at === -1 ? "" : pattern.slice(at + 1);
	return (
		/^(?:@[^@:/\\]+\/)?[^@:/\\]+$/.test(name) &&
		(isRegistrySpec(spec) ||
			/^npm:(?:@[^@:/\\]+\/)?[^@:/\\]+(?:@[^:/\\]*)?$/.test(spec))
	);
}

// A string as yarn writes it: bare only when it starts with a letter and holds
// nothing yarn quotes, else in quotes. yarn never needs a backslash for what a
// registry entry holds, and its parser has rules of its own for them.
const YARN_STRING = /"([^"\\]*)"|((?!true|false)[A-Za-z][^\s:,"\\[\]]*)/y;

/** The string at `at` as { text, end }, or null. */
function yarnString(line, at) {
	YARN_STRING.lastIndex = at;
	const m = YARN_STRING.exec(line);
	return m && { text: m[1] ?? m[2], end: YARN_STRING.lastIndex };
}

/** The keys of an unindented line (`a@1, "b@>= 2":`), or null. */
function yarnKeyLine(line) {
	const keys = [];
	for (let at = 0; ; ) {
		const key = yarnString(line, at);
		if (!key?.text) return null;
		keys.push(key.text);
		if (line.slice(key.end) === ":") return keys;
		if (!line.startsWith(", ", key.end)) return null;
		at = key.end + 2;
	}
}

/**
 * The keys of a yarn v1 lockfile as { keys }, or { reason } when yarn could
 * not resolve everything from the file alone.
 *
 * yarn classic looks up whatever the lockfile does not answer: at the
 * registry, or at the host or path a spec names. So the file has to be closed:
 * every entry has a "resolved" line, every dependency of an entry is a key,
 * and nothing in it names a host or a path. And it has to be read the way yarn
 * reads it, or a key seen here is not a key there: only the form yarn itself
 * writes is accepted (a blank line inside an entry, for one, makes yarn's
 * parser drop the rest of the file).
 */
function readYarnLock(text) {
	const keys = new Set();
	const wanted = new Map(); // dependency pattern -> first line that asks for it
	const at = (n, what) => ({ reason: `yarn.lock line ${n} ${what}` });
	const unreadable = (n) => at(n, "is not in the form yarn writes");
	const foreign = (n) =>
		at(n, "names a host or a path, which yarn could open during the audit");
	let entry = 0; // line of the entry being read, 0 outside one
	let resolved = false;
	let block = ""; // the nested map being read
	// One more, empty line closes the last entry.
	const lines = [...text.replace(/^\uFEFF/, "").split(/\r?\n/), ""];
	for (const [i, line] of lines.entries()) {
		const n = i + 1;
		const outside = line === "" || line[0] === "#";
		if (!outside && /\p{Cc}/u.test(line)) return unreadable(n);
		const indent = outside ? 0 : line.search(/[^ ]/);
		if (indent === 0) {
			if (entry && !resolved) return at(entry, 'has no "resolved" line');
			entry = 0;
			block = "";
			if (outside) continue;
			const names = yarnKeyLine(line);
			if (!names) return unreadable(n);
			if (!names.every(isRegistryPattern)) return foreign(n);
			for (const name of names) keys.add(name);
			entry = n;
			resolved = false;
			continue;
		}
		if (!entry || (indent !== 2 && !(indent === 4 && block))) {
			return unreadable(n);
		}
		const name = yarnString(line, indent);
		if (!name?.text) return unreadable(n);
		const rest = line.slice(name.end);
		if (indent === 2 && rest === ":") {
			block = name.text;
			continue;
		}
		const value = yarnString(line, name.end + 1);
		// `permissions` holds bare booleans.
		const whole = value?.end === line.length || /^ (?:true|false)$/.test(rest);
		if (rest[0] !== " " || !whole) return unreadable(n);
		if (indent === 2) {
			block = "";
			if (isYarnDepBlock(name.text)) return unreadable(n);
			if (name.text === "resolved") resolved = Boolean(value?.text);
		} else if (isYarnDepBlock(block)) {
			if (!value) return unreadable(n);
			const pattern = `${name.text}@${value.text}`;
			if (!isRegistryPattern(pattern)) return foreign(n);
			if (!wanted.has(pattern)) wanted.set(pattern, n);
		}
	}
	for (const [pattern, n] of wanted) {
		if (!keys.has(pattern)) {
			return at(n, "asks for a dependency the file has no entry for");
		}
	}
	return { keys };
}

function isYarnDepBlock(name) {
	return name === "dependencies" || name === "optionalDependencies";
}

/**
 * `*` stands for any run of characters inside one path segment. Matched by
 * hand in one pass: a RegExp built from project text backtracks on it.
 */
function matchStar(pattern, name) {
	const parts = pattern.split("*");
	if (parts.length === 1) return pattern === name;
	const first = parts[0];
	const last = parts[parts.length - 1];
	if (name.length < first.length + last.length) return false;
	if (!name.startsWith(first) || !name.endsWith(last)) return false;
	let pos = first.length;
	const end = name.length - last.length;
	for (let i = 1; i < parts.length - 1; i++) {
		const at = name.indexOf(parts[i], pos);
		if (at === -1 || at + parts[i].length > end) return false;
		pos = at + parts[i].length;
	}
	return true;
}

/** Does a path (as segments) match a pattern (as segments, `**` = any depth)? */
function matchSegments(segs, parts) {
	const memo = new Map();
	const from = (i, j) => {
		if (i === segs.length) return j === parts.length;
		const key = i * (parts.length + 1) + j;
		if (memo.has(key)) return memo.get(key);
		const ok =
			segs[i] === "**"
				? from(i + 1, j) || (j < parts.length && from(i, j + 1))
				: j < parts.length &&
					matchStar(segs[i], parts[j]) &&
					from(i + 1, j + 1);
		memo.set(key, ok);
		return ok;
	};
	return from(0, 0);
}

/**
 * Workspace patterns as segment lists: `include`, `exclude` (the negated
 * ones) and `limited`, true when a pattern had to be left out (too many, too
 * long, outside the project, or glob syntax this expander does not read).
 */
function workspacePatterns(pkg) {
	const raw = Array.isArray(pkg.workspaces)
		? pkg.workspaces
		: Array.isArray(pkg.workspaces?.packages)
			? pkg.workspaces.packages
			: [];
	const include = [];
	const exclude = [];
	let limited = raw.length > AUDIT_MAX_PATTERNS;
	for (const entry of raw.slice(0, AUDIT_MAX_PATTERNS)) {
		if (typeof entry !== "string" || !entry) continue;
		const negated = entry.startsWith("!");
		// Checked before anything scans the text: the patterns come from the project.
		if (entry.length > AUDIT_MAX_PATTERN_LENGTH) {
			limited ||= !negated;
			continue;
		}
		const path = (negated ? entry.slice(1) : entry).replaceAll("\\", "/");
		const segs = path
			.split("/")
			.filter(
				(seg, i, all) =>
					seg && seg !== "." && !(seg === "**" && all[i - 1] === "**"),
			);
		if (!segs.length) continue;
		if (
			segs.length > AUDIT_MAX_SEGMENTS ||
			path.startsWith("/") ||
			/^[A-Za-z]:/.test(path) ||
			segs.includes("..") ||
			/[?[\]{}()]/.test(path)
		) {
			limited ||= !negated;
			continue;
		}
		(negated ? exclude : include).push(segs);
	}
	return { include, exclude, limited };
}

function childDirs(dir) {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter(
				(e) =>
					e.isDirectory() &&
					e.name !== "node_modules" &&
					!e.name.startsWith("."),
			)
			.map((e) => e.name);
	} catch {
		return [];
	}
}

/**
 * Workspace directories (relative, "/"-separated) that hold a package.json.
 * The work is bounded whatever the patterns say: one visit budget for all of
 * them, and each (directory, rest of pattern) pair is expanded once, so a
 * pattern that repeats `**` costs the size of the tree, not a power of it.
 * A directory is listed once, however many patterns and positions reach it.
 * `list` is there for the tests to count that.
 */
export function expandWorkspaceDirs(root, patterns, list = childDirs) {
	const found = new Set();
	const listed = new Map();
	const children = (dir) => {
		if (!listed.has(dir)) listed.set(dir, list(dir));
		return listed.get(dir);
	};
	let budget = AUDIT_VISIT_BUDGET;
	let limited = false;
	for (const segs of patterns) {
		const seen = new Set();
		const visit = (abs, rel, at, depth) => {
			if (depth > AUDIT_MAX_DEPTH) return;
			const key = `${at}/${rel}`;
			if (seen.has(key)) return;
			seen.add(key);
			if (found.size >= AUDIT_MAX_WORKSPACES || budget <= 0) {
				limited = true;
				return;
			}
			budget--;
			if (at === segs.length) {
				if (rel && isRegularFile(join(abs, "package.json"))) found.add(rel);
				return;
			}
			const seg = segs[at];
			const step = (name, next) =>
				visit(join(abs, name), rel ? `${rel}/${name}` : name, next, depth + 1);
			if (seg === "**") {
				visit(abs, rel, at + 1, depth);
				for (const name of children(abs)) step(name, at);
			} else if (seg.includes("*")) {
				for (const name of children(abs)) {
					if (matchStar(seg, name)) step(name, at + 1);
				}
			} else if (isRealDir(join(abs, seg))) {
				step(seg, at + 1);
			}
		};
		visit(root, "", 0, 0);
	}
	return { dirs: [...found].sort(), limited };
}

/** package.json as an object; null unless it is a regular file holding one. */
function readManifest(file) {
	const data = readRegularFile(file, AUDIT_MAX_MANIFEST_BYTES);
	if (!data) return null;
	try {
		const pkg = JSON.parse(data.toString("utf-8").replace(/^\uFEFF/, ""));
		return pkg && typeof pkg === "object" && !Array.isArray(pkg) ? pkg : null;
	} catch {
		return null;
	}
}

/**
 * A manifest cut down to identity and dependency maps. `pick(name, spec)`
 * gives the spec to write, or null; `dropped` counts the ones it turned away.
 */
function reduceManifest(pkg, name, fields, pick) {
	const reduced = {
		name,
		version:
			typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0",
		private: true,
	};
	let dropped = 0;
	for (const field of fields) {
		const map = stringMap(pkg[field]);
		if (!map) continue;
		const kept = {};
		for (const [dep, spec] of Object.entries(map)) {
			const picked = pick(dep, spec);
			if (picked === null) dropped++;
			else kept[dep] = picked;
		}
		if (Object.keys(kept).length) reduced[field] = kept;
	}
	return { reduced, dropped };
}

function uniqueName(stem, used) {
	let name = stem;
	for (let n = 2; used.has(name); n++) name = `${stem}-${n}`;
	return name;
}

/**
 * The workspace packages to copy: { rel, pkg, name }, plus `limited` when
 * some had to be left out. Names are unique, because one repeated name makes
 * the tool refuse the whole audit.
 */
function collectWorkspaces(root, rootPkg, manager) {
	const patterns = workspacePatterns(rootPkg);
	const expanded = expandWorkspaceDirs(root, patterns.include);
	let limited = patterns.limited || expanded.limited;
	const used = new Set();
	const named = [];
	const nameless = [];
	for (const rel of expanded.dirs) {
		const parts = rel.split("/");
		if (patterns.exclude.some((segs) => matchSegments(segs, parts))) continue;
		const pkg = readManifest(join(root, rel, "package.json"));
		if (!pkg) continue;
		const hasName = typeof pkg.name === "string" && pkg.name !== "";
		// yarn classic leaves a workspace without a name or a version out of the
		// project; copying it would audit dependencies the project does not have.
		if (
			manager === "yarn" &&
			!(hasName && typeof pkg.version === "string" && pkg.version)
		) {
			continue;
		}
		if (!hasName) {
			nameless.push({ rel, pkg, name: parts[parts.length - 1] });
		} else if (used.has(pkg.name)) {
			limited = true;
		} else {
			used.add(pkg.name);
			named.push({ rel, pkg, name: pkg.name });
		}
	}
	// npm names a nameless workspace after its directory. Declared names are
	// settled first so a directory name never pushes a real one out.
	for (const child of nameless) {
		child.name = uniqueName(child.name, used);
		used.add(child.name);
	}
	const children = [...named, ...nameless].sort((a, b) =>
		a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0,
	);
	return { children, limited };
}

// Directories this process created and has not removed yet.
const liveAuditDirs = new Set();
let auditExitCleanupInstalled = false;

function removeAuditDir(dir) {
	liveAuditDirs.delete(dir);
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		/* no-op */
	}
}

function removeLiveAuditDirs() {
	for (const dir of [...liveAuditDirs]) removeAuditDir(dir);
}

/**
 * <config>/badi/audit-tmp, or null when it is not a real directory of the
 * user's that nobody else can write to. Package managers look at the parents
 * of their working directory, and in a shared temp directory those can hold
 * files from other accounts.
 */
function auditParentDir({ create = false } = {}) {
	try {
		const parent = join(configDir("badi"), "audit-tmp");
		if (create) mkdirSync(parent, { recursive: true, mode: 0o700 });
		const st = lstatSync(parent);
		if (!st.isDirectory()) return null;
		// Windows has neither owner ids nor these mode bits.
		const uid = process.getuid?.();
		if (uid !== undefined && (st.uid !== uid || st.mode & 0o022)) return null;
		return parent;
	} catch {
		return null;
	}
}

function makeAuditDir() {
	const parent = auditParentDir({ create: true });
	if (parent) {
		try {
			return mkdtempSync(join(parent, AUDIT_DIR_PREFIX));
		} catch {
			/* read-only, for one: use the temp directory */
		}
	}
	return mkdtempSync(join(tmpdir(), AUDIT_DIR_PREFIX));
}

/**
 * Remove what earlier runs left behind (a kill, a power cut). An hour is far
 * beyond any audit's timeout, so a directory still in use is never old enough.
 */
function removeStaleAuditDirs() {
	const parent = auditParentDir();
	if (!parent) return;
	try {
		for (const name of readdirSync(parent)) {
			if (!name.startsWith(AUDIT_DIR_PREFIX)) continue;
			const st = lstatOrNull(join(parent, name));
			if (!st?.isDirectory() || Date.now() - st.mtimeMs <= AUDIT_STALE_MS) {
				continue;
			}
			removeAuditDir(join(parent, name));
		}
	} catch {
		/* housekeeping only: the audit does not depend on it */
	}
}

function auditNotReady(status, reason) {
	return { status, reason, dir: null, partial: false };
}

/**
 * Build the isolated audit directory for `manager` ("npm" | "yarn" | "pnpm").
 *
 * Returns { status, reason, dir, partial }:
 *   "ready"    `dir` exists and the caller removes it (it is also removed
 *              when the process exits). `partial` is true when something the
 *              tool would have counted was left out; `reason` then says what.
 *   "skipped"  the project cannot be audited this way; `reason` says why.
 *   "failed"   the copy could not be made.
 *
 * Everything is read and decided before the directory is created, so a
 * process stopped during the (bounded) workspace expansion leaves nothing.
 */
export function prepareAuditDir(root, manager) {
	const lockName = Object.hasOwn(AUDIT_LOCKFILES, manager)
		? AUDIT_LOCKFILES[manager]
		: null;
	if (!lockName) return auditNotReady("failed", "unknown package manager");
	const lock = readAuditLock(root, lockName);
	if (lock.reason) return auditNotReady("skipped", lock.reason);

	let lockKeys = null;
	if (manager === "yarn") {
		const text = lock.bytes.toString("utf-8");
		if (!isYarnV1Lock(text)) {
			return auditNotReady(
				"skipped",
				"yarn.lock is not a yarn v1 lockfile, the only kind `yarn audit` reads; " +
					"run `yarn npm audit` in the project yourself",
			);
		}
		const read = readYarnLock(text);
		if (read.reason) {
			return auditNotReady(
				"skipped",
				`${read.reason}, and yarn is only started when yarn.lock answers everything by itself`,
			);
		}
		lockKeys = read.keys;
	}

	const registryReason = projectRegistryReason(root, manager);
	if (registryReason) return auditNotReady("skipped", registryReason);

	const rootPkg = readManifest(join(root, "package.json"));
	if (!rootPkg && manager === "yarn") {
		// npm and pnpm audit what the lockfile lists. yarn audits what the
		// manifest asks for, so without one it would report a clean nothing.
		return auditNotReady(
			"skipped",
			"package.json is missing or not a regular file, and yarn audits what the manifest asks for",
		);
	}

	const { children, limited } = rootPkg
		? collectWorkspaces(root, rootPkg, manager)
		: { children: [], limited: false };

	// yarn classic resolves from the lockfile only when every pattern in the
	// manifests is one of its keys (readYarnLock made sure those are safe).
	// Anything else is resolved live: registry lookups, tarball URLs, paths,
	// `git ls-remote` against a host the project names. A sibling workspace is
	// the one legitimate unpinned entry (yarn links it locally), and dropping
	// it would change the counts. yarn asks the registry when the sibling's
	// version is outside the range, so the exact version is written instead.
	// yarn never installs peer dependencies.
	const siblings = new Map(
		children.map((child) => [child.name, child.pkg.version]),
	);
	const forYarn = manager === "yarn";
	const fields = forYarn
		? AUDIT_DEP_FIELDS.filter((field) => field !== "peerDependencies")
		: AUDIT_DEP_FIELDS;
	const pick = (dep, spec) => {
		if (!forYarn || lockKeys.has(`${dep}@${spec}`)) return spec;
		const version = siblings.get(dep);
		return isRegistrySpec(spec) && isPlainVersion(version) ? version : null;
	};

	const rootName =
		typeof rootPkg?.name === "string" && rootPkg.name
			? rootPkg.name
			: "audit-target";
	const main = reduceManifest(rootPkg ?? {}, rootName, fields, pick);
	let dropped = main.dropped;
	const files = [];
	for (const child of children) {
		const part = reduceManifest(child.pkg, child.name, fields, pick);
		dropped += part.dropped;
		files.push([child.rel, part.reduced]);
	}
	if (children.length) {
		main.reduced.workspaces = children.map((child) => child.rel);
	}
	let droppedResolutions = 0;
	if (forYarn) {
		const kept = {};
		for (const [key, value] of Object.entries(
			stringMap(rootPkg.resolutions) ?? {},
		)) {
			// `a/**/b` replaces the spec of `b`, so `b@<value>` is what yarn asks
			// for. One that is not a key would be looked up live.
			const name = key.match(/(?:@[^/]+\/)?[^/]+/g)?.pop();
			if (lockKeys.has(`${name}@${value}`)) kept[key] = value;
			else droppedResolutions++;
		}
		if (Object.keys(kept).length) main.reduced.resolutions = kept;
	}

	// Only yarn's counts depend on the manifests, so only there does a missing
	// piece make the result partial.
	const notes = [];
	if (dropped) {
		notes.push(
			`${dropped} dependency ${dropped === 1 ? "entry" : "entries"} yarn cannot resolve from yarn.lock alone`,
		);
	}
	if (droppedResolutions) {
		notes.push(
			`${droppedResolutions} resolution${droppedResolutions === 1 ? "" : "s"} yarn.lock has no entry for`,
		);
	}
	if (forYarn && limited) notes.push("some workspace packages");

	let dir = null;
	try {
		dir = makeAuditDir();
		liveAuditDirs.add(dir);
		if (!auditExitCleanupInstalled) {
			auditExitCleanupInstalled = true;
			process.on("exit", removeLiveAuditDirs);
		}
		// The bytes that were inspected are the bytes the tool gets.
		writeFileSync(join(dir, lockName), lock.bytes);
		writeFileSync(
			join(dir, "package.json"),
			`${JSON.stringify(main.reduced)}\n`,
		);
		if (manager === "pnpm") {
			// Makes this directory the workspace root. Without it pnpm searches
			// the parents for a pnpm-workspace.yaml and a pnpmfile.
			writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages: []\n");
		}
		for (const [rel, reduced] of files) {
			mkdirSync(join(dir, rel), { recursive: true });
			writeFileSync(
				join(dir, rel, "package.json"),
				`${JSON.stringify(reduced)}\n`,
			);
		}
		return {
			status: "ready",
			reason: notes.length ? `left out: ${notes.join(", ")}` : "",
			dir,
			partial: notes.length > 0,
		};
	} catch (e) {
		if (dir) removeAuditDir(dir);
		return auditNotReady(
			"failed",
			`the isolated copy could not be written (${e?.code || "error"})`,
		);
	}
}

/**
 * Critical/high counts from `<manager> audit --json` output, or null when the
 * output holds no vulnerability count object (an error report, a timeout, a
 * proxy's HTML). Null is not zero: no report says nothing about the project.
 */
export function parseAuditCounts(manager, stdout) {
	const text = String(stdout || "");
	let counts = null;
	try {
		if (manager === "yarn") {
			// JSON lines; the summary is the last one of its type.
			const lines = text.split("\n");
			for (let i = lines.length - 1; i >= 0 && !counts; i--) {
				if (!lines[i].includes('"auditSummary"')) continue;
				counts = JSON.parse(lines[i]).data?.vulnerabilities ?? null;
			}
		} else {
			counts = JSON.parse(text).metadata?.vulnerabilities ?? null;
		}
	} catch {
		return null;
	}
	if (!counts || typeof counts !== "object") return null;
	const critical = counts.critical;
	const high = counts.high;
	if (
		!Number.isInteger(critical) ||
		!Number.isInteger(high) ||
		critical < 0 ||
		high < 0
	) {
		return null;
	}
	return { critical, high };
}

/**
 * The tool's own account of why it produced no report, or "". First line
 * only: what follows is a stack trace.
 */
function auditErrorSummary(stdout, stderr) {
	const firstLine = (text) => cleanAuditText(text.split("\n")[0], 200);
	for (const text of [stdout, stderr]) {
		if (!text) continue;
		try {
			// npm and pnpm: one document with an `error` object.
			const error = JSON.parse(text)?.error;
			if (error && typeof error === "object") {
				const parts = [error.code, error.summary || error.message]
					.filter((part) => typeof part === "string" && part)
					.map(firstLine);
				if (parts.length) return parts.join(": ");
			}
		} catch {
			/* not one document: try yarn's JSON lines */
		}
		for (const line of text.split("\n")) {
			if (!line.startsWith('{"type":"error"')) continue;
			try {
				const data = JSON.parse(line).data;
				if (typeof data === "string" && data) return firstLine(data);
			} catch {
				/* keep looking */
			}
		}
	}
	return "";
}

function auditEnv(manager) {
	const env = {
		...process.env,
		// yarn: do not hand over to the script a .yarnrc `yarn-path` names.
		YARN_IGNORE_PATH: "1",
		// corepack: do not obey a `packageManager` field found in a parent of
		// the temp directory.
		COREPACK_ENABLE_PROJECT_SPEC: "0",
	};
	// pnpm only. npm warns about env config keys it does not know and says it
	// will reject them in a later major, so it must never see this one.
	if (manager === "pnpm") env.npm_config_ignore_pnpmfile = "true";
	return env;
}

/**
 * The global npmrc npm uses on this machine. npm derives its place from the
 * prefix, so with --prefix alone it would miss the file, and with it the
 * registry or proxy an administrator set there: the package names would go to
 * the public registry instead.
 */
function npmGlobalConfig(run) {
	const path = run("config get globalconfig --no-workspaces --no-json").trim();
	if (!isAbsolute(path)) throw new Error("npm gave no global config path");
	return path;
}

function auditResult(status, reason, counts = null, partial = false) {
	return {
		status,
		reason: cleanAuditText(reason),
		critical: counts ? counts.critical : null,
		high: counts ? counts.high : null,
		partial,
	};
}

/**
 * Run `<manager> audit --json` against an isolated copy of the project's
 * dependency data. Always returns { status, reason, critical, high, partial }:
 *   "ran"      the tool produced a report; critical/high are its counts.
 *              `partial` (with `reason`) when part of the project was left out.
 *   "skipped"  decided without starting the tool; `reason` says why.
 *   "failed"   the tool was started, or should have been, and gave no report.
 * critical/high are null unless the status is "ran": a run without a report
 * must never read as a clean one.
 *
 * A non-zero exit is the normal outcome when findings exist; the report is
 * still on stdout, so it is read from the thrown error as well.
 */
export function runIsolatedAudit(root, manager, timeoutMs = 25_000) {
	removeStaleAuditDirs();
	const prep = prepareAuditDir(root, manager);
	if (prep.status !== "ready") return auditResult(prep.status, prep.reason);
	if (!commandAvailable(manager)) {
		removeAuditDir(prep.dir);
		return auditResult("failed", `${manager} was not found on PATH`);
	}
	// A signal handler cannot run while execSync blocks. Registering one still
	// matters: it replaces the default action (die at once, directory left
	// behind) so the `finally` below gets to run once the tool has returned.
	const onSignal = (_signal, number) => {
		removeLiveAuditDirs();
		process.exit(128 + number);
	};
	const signals = ["SIGTERM", "SIGINT", "SIGHUP"];
	for (const signal of signals) process.on(signal, onSignal);
	const deadline = Date.now() + timeoutMs;
	const env = auditEnv(manager);
	const run = (args) =>
		execSync(`${manager} ${args}`, {
			cwd: prep.dir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: Math.max(1, deadline - Date.now()),
			killSignal: "SIGKILL", // execSync waits for a tool that ignores SIGTERM
			maxBuffer: 64 * 1024 * 1024,
			env,
		});
	let args = "audit --json";
	let stdout = "";
	let stderr = "";
	let failure = "";
	let auditing = false;
	try {
		if (manager === "npm") {
			env.npm_config_globalconfig = npmGlobalConfig(run);
			// The working directory is the project: npm is not to look for one
			// among its parents.
			args += " --prefix .";
		}
		auditing = true;
		stdout = run(args);
	} catch (e) {
		stdout = auditing && typeof e?.stdout === "string" ? e.stdout : "";
		stderr = typeof e?.stderr === "string" ? e.stderr : "";
		if (e?.code === "ETIMEDOUT") {
			failure = `${manager} audit timed out after ${Math.round(timeoutMs / 1000)} s`;
		} else if (e?.code === "ENOBUFS") {
			failure = `${manager} audit printed more than 64 MiB`;
		} else if (e?.signal) {
			failure = `${manager} audit was interrupted (${e.signal})`;
		} else if (!auditing) {
			failure = "npm did not say where its global configuration is";
		}
	} finally {
		removeAuditDir(prep.dir);
		for (const signal of signals) process.off(signal, onSignal);
	}
	const counts = parseAuditCounts(manager, stdout);
	if (!counts) {
		return auditResult(
			"failed",
			failure || auditErrorSummary(stdout, stderr) || "no parsable report",
		);
	}
	return auditResult("ran", prep.reason, counts, prep.partial);
}

/** How both callers word an audit that produced no report. */
export function auditNotRunText(result) {
	return `not run: ${result?.reason || "no reason given"}`;
}

// ─── Plan approvals ───
//
// An approved plan is injected into the agent's context labelled "approved",
// so the approval has to be something a repository cannot grant itself. The
// marker next to the plan (.claude/plans/<slug>.approved) is a file anyone
// can commit. The record that counts lives in the user's config directory and
// is bound to the project the plan sits in and to the plan's content: a plan
// that arrived with a clone, or that changed after it was approved, is not
// approved here.
//
// Two rules keep that binding intact when the repository ships symlinks:
//   - The plan is read once. The bytes that were hashed are the bytes that
//     get used; a second read could land on a different file.
//   - The record is keyed by the project root, not by where the plan path
//     resolves. Everything below the root is repository content, and Node's
//     own realpath does not always agree with the kernel about where a link
//     there leads.

export const PLAN_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Where the OS says a path is; the path as given when it cannot say. */
function nativeRealpath(path) {
	const abs = resolve(path);
	try {
		return realpathSync.native(abs);
	} catch {
		return abs;
	}
}

/**
 * Identity of an approval: the project root plus the plan's file name.
 * `mdPath` is <root>/.claude/plans/<slug>.md. The two levels between the plan
 * and the root are stepped over lexically, so a linked `.claude` or
 * `.claude/plans` cannot move the identity into another project.
 */
function planKey(mdPath) {
	const abs = resolve(mdPath);
	const root = nativeRealpath(resolve(dirname(abs), "..", ".."));
	return join(root, ".claude", "plans", basename(abs));
}

function sha256Hex(data) {
	return createHash("sha256").update(data).digest("hex");
}

// One file per approval: approving, denying or resetting one plan never
// rewrites the record of another, so runs that overlap cannot lose each
// other's work and a damaged file costs one approval, not all of them.
function planRecordFile(key) {
	return join(configDir("badi"), "plan-approvals", `${sha256Hex(key)}.json`);
}

function readPlanRecord(key) {
	try {
		const record = JSON.parse(readFileSync(planRecordFile(key), "utf-8"));
		return typeof record?.sha256 === "string" ? record : null;
	} catch {
		return null;
	}
}

function writePlanRecord(key, record) {
	const file = planRecordFile(key);
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const body = `${JSON.stringify(record, null, 2)}\n`;
	// Renamed into place, so a reader sees the old record or the new one and
	// never half of either.
	const tmp = `${file}.${process.pid}.tmp`;
	try {
		writeFileSync(tmp, body, { mode: 0o600 });
		renameSync(tmp, file);
	} catch (e) {
		try {
			rmSync(tmp, { force: true });
		} catch {}
		// Windows refuses to rename over a file another process has open.
		if (e?.code !== "EPERM" && e?.code !== "EBUSY") throw e;
		writeFileSync(file, body, { mode: 0o600 });
	}
}

/**
 * The plan's bytes, read once. null unless the plan is a regular file in real
 * directories.
 */
function readPlanBytes(mdPath) {
	try {
		// A link, at the plan or on the way to it, would let the repository
		// choose which file is read, and a pipe or device would hang the hook.
		if (!linkFreeDir(dirname(mdPath))) return null;
		if (!lstatSync(mdPath).isFile()) return null;
		return readFileSync(mdPath);
	} catch {
		return null;
	}
}

/**
 * Read a plan and say whether the user approved exactly these bytes:
 *   "valid"   approved on this machine and unchanged since
 *   "stale"   approved on this machine, content changed afterwards
 *   "missing" never approved here, or not a regular file
 * `content` (only when valid) is decoded from the bytes that were checked.
 * A caller that acts on the plan must use it and must not read the file again.
 */
export function readApprovedPlan(mdPath) {
	// Record first: a plan that was never approved here is not opened at all,
	// however large the file the repository put there.
	const record = readPlanRecord(planKey(mdPath));
	if (!record) return { state: "missing" };
	const bytes = readPlanBytes(mdPath);
	if (!bytes) return { state: "missing" };
	if (record.sha256 !== sha256Hex(bytes)) return { state: "stale" };
	return {
		state: "valid",
		content: bytes.toString("utf-8"),
		approvedAt:
			typeof record.approvedAt === "string" ? record.approvedAt : null,
	};
}

/** Approval state alone, for callers that only report it. */
export function planApprovalState(mdPath) {
	const { state, approvedAt } = readApprovedPlan(mdPath);
	return state === "valid" ? { state, approvedAt } : { state };
}

/**
 * Record the user's approval of the plan as it is right now. Returns what was
 * approved ({ sha256, size, content, approvedAt }) so the caller can show it,
 * or null when there is no regular plan file to approve.
 */
export function recordPlanApproval(mdPath) {
	const bytes = readPlanBytes(mdPath);
	if (!bytes) return null;
	const key = planKey(mdPath);
	const record = {
		// Not read back: the file name is a hash, and this tells a person
		// looking into the directory which plan a record belongs to.
		plan: key,
		sha256: sha256Hex(bytes),
		approvedAt: isoTimestamp(),
	};
	writePlanRecord(key, record);
	return {
		sha256: record.sha256,
		size: bytes.length,
		content: bytes.toString("utf-8"),
		approvedAt: record.approvedAt,
	};
}

/**
 * Forget the approval (deny / reset). The plan file may already be gone.
 * Returns whether there was a record; throws when one exists and cannot be
 * removed, because the plan then still counts as approved.
 */
export function removePlanApproval(mdPath) {
	try {
		unlinkSync(planRecordFile(planKey(mdPath)));
		return true;
	} catch (e) {
		if (e?.code === "ENOENT") return false;
		throw e;
	}
}
