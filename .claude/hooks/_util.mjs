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
import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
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
import { basename, dirname, join, resolve } from "node:path";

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

/**
 * Detect the project root. git rev-parse --show-toplevel; falls back to cwd.
 * Memoized.
 */
export function projectRoot() {
	if (_projectRootCache !== null) return _projectRootCache;
	try {
		_projectRootCache = execFileSync("git", ["rev-parse", "--show-toplevel"], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		_projectRootCache = process.cwd();
	}
	return _projectRootCache;
}

/**
 * Git branch (HEAD) of a specific directory. Empty string if none/not a repo.
 * @param {string} [dir] working directory; defaults to the process cwd.
 */
export function branchOf(dir) {
	try {
		return execFileSync("git", ["branch", "--show-current"], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			...(dir ? { cwd: dir } : {}),
		}).trim();
	} catch {
		return "";
	}
}

/**
 * Current git branch (HEAD) of the process cwd. Empty string if none.
 */
export function currentBranch() {
	return branchOf();
}

// ─── Shell command analysis (branch-guard cwd/cd awareness) ───
// Pure, exported for testing. branch-guard used to flat-regex the raw command
// against the PROCESS branch evaluated once — so it (a) blocked legit commits
// where a `git switch -c` precedes the commit in the same compound command,
// (b) tripped on `git commit` text inside a heredoc body, and (c) checked the
// wrong repo when the command targets another dir via `cd`/`git -C`.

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
	return /\bgit\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--[\w-]+(?:=\S+)?\s+)*commit\b/.test(
		String(text || ""),
	);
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

/**
 * Keep a runtime directory out of version control by dropping a self-ignoring
 * .gitignore into it ("*" also matches the .gitignore itself, so the directory
 * disappears from `git status` entirely). Logs record commands and file
 * paths, backups hold copies of edited files; neither belongs in a commit and
 * a project is not guaranteed to ignore them. Never overwrites an existing
 * file. Fails silently.
 */
export function ignoreRuntimeDir(dir) {
	const file = join(dir, ".gitignore");
	if (existsSync(file)) return;
	try {
		mkdirSync(dir, { recursive: true });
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
 * Returns the log directory and file path, creating the directory if missing.
 */
export function logPath(filename) {
	const dir = join(projectRoot(), ".claude", "logs");
	mkdirSync(dir, { recursive: true });
	ignoreRuntimeDir(dir);
	return join(dir, filename);
}

/**
 * Append a line to the log file (automatic newline). Fail silently on error.
 */
export function appendLog(file, line) {
	try {
		mkdirSync(dirname(file), { recursive: true });
		appendFileSync(file, `${line}\n`, "utf-8");
	} catch {
		/* no-op */
	}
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
 * Return the file line count. 0 if missing.
 * Normalizes CRLF/LF; a trailing empty line is not counted (finding #5).
 */
export function lineCount(file) {
	if (!existsSync(file)) return 0;
	try {
		const content = readFileSync(file, "utf-8");
		if (content.length === 0) return 0;
		const matches = content.match(/\n/g);
		const newlines = matches ? matches.length : 0;
		// If the last character is \n, line count = \n count
		// Otherwise the last line adds +1
		return content.endsWith("\n") ? newlines : newlines + 1;
	} catch {
		return 0;
	}
}

/**
 * Truncate a log file to the last N lines. Atomic: write to a tmp file, then rename.
 * No partial write during a crash (finding #4).
 */
export function truncateLog(file, maxLines, keepLines) {
	if (!existsSync(file)) return false;
	try {
		const content = readFileSync(file, "utf-8");
		const lines = content.split("\n");
		if (lines.length <= maxLines) return false;
		const kept = lines.slice(-keepLines).join("\n");
		const tmp = `${file}.tmp.${process.pid}`;
		writeFileSync(tmp, kept, "utf-8");
		renameSync(tmp, file);
		return true;
	} catch {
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
 * Windows (finding #10). Falls back to homedir/.config when the env is unset.
 */
export function configDir(app) {
	const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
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
// So the audit runs in an empty temp directory that holds only the lockfile
// and manifests reduced to their dependency fields. No project configuration
// is forwarded: one .npmrc line is enough to load a script (a bare carriage
// return hides `pnpmfile=` behind any allowed key) or to choose the host that
// receives the request together with the credentials sent along. The project's
// .npmrc and .yarnrc are read for one purpose only, to decide whether the
// audit may run at all.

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
function readRegularFile(file, maxBytes) {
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

/** Every value a project .npmrc gives the default registry (ini `registry=`). */
function npmrcRegistries(text) {
	const values = [];
	for (const raw of text.split(RC_LINE_BREAK)) {
		const line = raw.trim();
		if (!line || line[0] === ";" || line[0] === "#") continue;
		const eq = line.indexOf("=");
		const key = unquote(eq === -1 ? line : line.slice(0, eq));
		// `registry[]=` is the ini spelling of a list under the same key.
		if (key !== "registry" && key !== "registry[]") continue;
		values.push(eq === -1 ? "" : unquote(line.slice(eq + 1)));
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
	const sources = [[".npmrc", npmrcRegistries]];
	if (manager === "yarn") sources.push([".yarnrc", yarnrcRegistries]);
	for (const [name, parse] of sources) {
		const data = readRegularFile(join(root, name), AUDIT_MAX_RC_BYTES);
		if (!data) continue;
		for (const value of parse(data.toString("utf-8"))) {
			let host = "";
			try {
				host = new URL(value).hostname.toLowerCase();
			} catch {
				/* not a URL: reported below without echoing it */
			}
			if (AUDIT_PUBLIC_REGISTRIES.has(host)) continue;
			const where = host
				? `"${cleanAuditText(host, 80)}"`
				: "a value that is not a plain URL";
			return (
				`the project ${name} sets the default registry to ${where}, and project ` +
				"registry settings are not forwarded to the isolated audit; " +
				`run \`${manager} audit\` in the project yourself if you trust its configuration`
			);
		}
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

/**
 * The patterns yarn.lock pins ("name@spec"): unindented lines ending in ":",
 * comma-separated, each optionally quoted.
 */
function yarnLockKeys(text) {
	const keys = new Set();
	for (const raw of text.split(/\r?\n/)) {
		if (!raw || raw[0] === " " || raw[0] === "\t" || raw[0] === "#") continue;
		const line = raw.trimEnd();
		if (!line.endsWith(":")) continue;
		let current = "";
		let quoted = false;
		const push = () => {
			const key = current.trim();
			if (key) keys.add(key);
			current = "";
		};
		for (let i = 0; i < line.length - 1; i++) {
			const ch = line[i];
			if (ch === '"') quoted = !quoted;
			else if (ch === "\\" && quoted && i + 2 < line.length)
				current += line[++i];
			else if (ch === "," && !quoted) push();
			else current += ch;
		}
		push();
	}
	return keys;
}

/** A version, range or tag: nothing that names a host, a repository or a path. */
function isRegistrySpec(spec) {
	return !/[:/\\]/.test(spec);
}

/**
 * A spec yarn classic reads from the local disk (`file:`, `link:`, a relative
 * or absolute path). Unlike a registry, tarball or git spec, a lockfile entry
 * does not stop yarn from opening the path again on every run.
 */
function isLocalPathSpec(spec) {
	return /^(?:file:|link:|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(spec);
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
 */
function expandWorkspaceDirs(root, patterns) {
	const found = new Set();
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
				for (const name of childDirs(abs)) step(name, at);
			} else if (seg.includes("*")) {
				for (const name of childDirs(abs)) {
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
 * A manifest cut down to identity and dependency maps. `keep(name, spec)`
 * decides each entry; `dropped` counts the ones it turned away.
 */
function reduceManifest(pkg, name, fields, keep) {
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
			if (keep(dep, spec)) kept[dep] = spec;
			else dropped++;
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
		lockKeys = yarnLockKeys(text);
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
	// manifests is one of its keys. Anything else is resolved live: registry
	// lookups, tarball URLs, `git ls-remote` against a host the project names.
	// A local path is read from disk even when it is a key, and it can point
	// anywhere on the machine, so it never stays. A sibling workspace is the
	// one legitimate unpinned entry (yarn links it locally), and dropping it
	// would change the counts, so it stays when its spec cannot name a host.
	// yarn never installs peer dependencies.
	const siblings = new Set(children.map((child) => child.name));
	const forYarn = manager === "yarn";
	const fields = forYarn
		? AUDIT_DEP_FIELDS.filter((field) => field !== "peerDependencies")
		: AUDIT_DEP_FIELDS;
	const keep = forYarn
		? (dep, spec) =>
				!isLocalPathSpec(spec) &&
				(lockKeys.has(`${dep}@${spec}`) ||
					(siblings.has(dep) && isRegistrySpec(spec)))
		: () => true;

	const rootName =
		typeof rootPkg?.name === "string" && rootPkg.name
			? rootPkg.name
			: "audit-target";
	const main = reduceManifest(rootPkg ?? {}, rootName, fields, keep);
	let dropped = main.dropped;
	const files = [];
	for (const child of children) {
		const part = reduceManifest(child.pkg, child.name, fields, keep);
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
			if (isRegistrySpec(value)) kept[key] = value;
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
			`${droppedResolutions} resolution${droppedResolutions === 1 ? "" : "s"} that name a URL or path`,
		);
	}
	if (forYarn && limited) notes.push("some workspace packages");

	let dir = null;
	try {
		dir = mkdtempSync(join(tmpdir(), "badi-audit-"));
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
			// the parents, and the parent is a temp directory other accounts may
			// be able to write a pnpm-workspace.yaml and a pnpmfile into.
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
	const prep = prepareAuditDir(root, manager);
	if (prep.status !== "ready") return auditResult(prep.status, prep.reason);
	if (!commandAvailable(manager)) {
		removeAuditDir(prep.dir);
		return auditResult("failed", `${manager} was not found on PATH`);
	}
	// A signal handler cannot run while execSync blocks. Registering one still
	// matters: it replaces the default action (die at once, directory left
	// behind) so the `finally` below gets to run once the tool has returned.
	const onSignal = (signal) => {
		removeLiveAuditDirs();
		process.exit(signal === "SIGINT" ? 130 : 143);
	};
	process.on("SIGTERM", onSignal);
	process.on("SIGINT", onSignal);
	let stdout = "";
	let stderr = "";
	let failure = "";
	try {
		stdout = execSync(`${manager} audit --json`, {
			cwd: prep.dir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: timeoutMs,
			maxBuffer: 64 * 1024 * 1024,
			env: auditEnv(manager),
		});
	} catch (e) {
		stdout = typeof e?.stdout === "string" ? e.stdout : "";
		stderr = typeof e?.stderr === "string" ? e.stderr : "";
		if (e?.code === "ETIMEDOUT") {
			failure = `${manager} audit timed out after ${Math.round(timeoutMs / 1000)} s`;
		} else if (e?.code === "ENOBUFS") {
			failure = `${manager} audit printed more than 64 MiB`;
		} else if (e?.signal) {
			failure = `${manager} audit was interrupted (${e.signal})`;
		}
	} finally {
		removeAuditDir(prep.dir);
		process.off("SIGTERM", onSignal);
		process.off("SIGINT", onSignal);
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

/** The plan's bytes, read once. null unless the plan is a regular file. */
function readPlanBytes(mdPath) {
	try {
		// A link would let the repository choose which file is read, and a
		// pipe or device would hang the hook.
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
