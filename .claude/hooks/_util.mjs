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
	copyFileSync,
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
// So the audit runs in an empty temp directory that holds only the lockfile,
// manifests reduced to their dependency fields, and the registry/auth lines of
// the project .npmrc. Nothing else from the project is visible to the tool.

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
// .npmrc lines that only say where to ask and how to authenticate. Everything
// else (script hooks, pnpmfile paths, TLS switches) stays behind.
const NPMRC_KEEP =
	/^\s*(?:(?:@[\w.-]+:)?registry|\/\/[^\s=]+:(?:_authToken|_auth|_password|username)|always-auth)\s*=/;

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

/** package.json reduced to identity + dependency maps. null if unreadable. */
function readReducedManifest(file) {
	if (!isRegularFile(file)) return null;
	let pkg;
	try {
		pkg = JSON.parse(readFileSync(file, "utf-8"));
	} catch {
		return null;
	}
	if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return null;
	const reduced = {
		name: typeof pkg.name === "string" && pkg.name ? pkg.name : "audit-target",
		version:
			typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0",
		private: true,
	};
	for (const field of AUDIT_DEP_FIELDS) {
		const map = stringMap(pkg[field]);
		if (map) reduced[field] = map;
	}
	return { reduced, pkg };
}

function workspacePatterns(pkg) {
	const raw = Array.isArray(pkg.workspaces)
		? pkg.workspaces
		: Array.isArray(pkg.workspaces?.packages)
			? pkg.workspaces.packages
			: [];
	return raw
		.filter((p) => typeof p === "string" && p && !p.startsWith("!"))
		.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""))
		.filter(
			(p) =>
				p &&
				!p.startsWith("/") &&
				!/^[A-Za-z]:/.test(p) &&
				!p.split("/").includes(".."),
		);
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

/** Workspace directories (relative, "/"-separated) that hold a package.json. */
function expandWorkspaceDirs(root, patterns) {
	const found = new Set();
	const visit = (abs, rel, segs, depth) => {
		if (found.size >= AUDIT_MAX_WORKSPACES || depth > AUDIT_MAX_DEPTH) return;
		if (segs.length === 0) {
			if (rel && isRegularFile(join(abs, "package.json"))) found.add(rel);
			return;
		}
		const [seg, ...rest] = segs;
		const step = (name, nextSegs) =>
			visit(
				join(abs, name),
				rel ? `${rel}/${name}` : name,
				nextSegs,
				depth + 1,
			);
		if (seg === "**") {
			visit(abs, rel, rest, depth);
			for (const name of childDirs(abs)) step(name, segs);
		} else if (seg.includes("*")) {
			const re = new RegExp(
				`^${seg
					.split("*")
					.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
					.join("[^/]*")}$`,
			);
			for (const name of childDirs(abs)) if (re.test(name)) step(name, rest);
		} else if (seg !== "." && isRealDir(join(abs, seg))) {
			step(seg, rest);
		}
	};
	for (const p of patterns) visit(root, "", p.split("/"), 0);
	return [...found].sort();
}

/**
 * Build the isolated audit directory for `manager` ("npm" | "yarn" | "pnpm").
 * Returns its path, or null when there is nothing safe to audit (unknown
 * manager, lockfile missing or not a regular file). The caller removes it.
 */
export function prepareAuditDir(root, manager) {
	const lockName = AUDIT_LOCKFILES[manager];
	if (!lockName) return null;
	const lock = join(root, lockName);
	if (!isRegularFile(lock)) return null;
	const dir = mkdtempSync(join(tmpdir(), "badi-audit-"));
	try {
		copyFileSync(lock, join(dir, lockName));
		const rootManifest = readReducedManifest(join(root, "package.json"));
		const manifest = rootManifest?.reduced ?? {
			name: "audit-target",
			version: "0.0.0",
			private: true,
		};
		if (rootManifest) {
			const workspaces = [];
			const patterns = workspacePatterns(rootManifest.pkg);
			for (const rel of patterns.length
				? expandWorkspaceDirs(root, patterns)
				: []) {
				const child = readReducedManifest(join(root, rel, "package.json"));
				if (!child) continue;
				mkdirSync(join(dir, rel), { recursive: true });
				writeFileSync(
					join(dir, rel, "package.json"),
					`${JSON.stringify(child.reduced)}\n`,
				);
				workspaces.push(rel);
			}
			if (workspaces.length) manifest.workspaces = workspaces;
			const resolutions = stringMap(rootManifest.pkg.resolutions);
			if (resolutions) manifest.resolutions = resolutions;
		}
		writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest)}\n`);

		const npmrc = join(root, ".npmrc");
		if (isRegularFile(npmrc) && statSync(npmrc).size <= 64 * 1024) {
			const kept = readFileSync(npmrc, "utf-8")
				.split(/\r?\n/)
				.filter((line) => NPMRC_KEEP.test(line));
			if (kept.length) {
				writeFileSync(join(dir, ".npmrc"), `${kept.join("\n")}\n`, {
					mode: 0o600,
				});
			}
		}
		return dir;
	} catch {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			/* no-op */
		}
		return null;
	}
}

/**
 * Run `<manager> audit --json` against an isolated copy of the project's
 * dependency data. Returns the raw stdout, or null when no audit was run.
 * A non-zero exit is the normal outcome when findings exist — the report is
 * still on stdout, so it is read from the thrown error as well.
 */
export function runIsolatedAudit(root, manager, timeoutMs = 25_000) {
	const dir = prepareAuditDir(root, manager);
	if (!dir) return null;
	try {
		return execSync(`${manager} audit --json`, {
			cwd: dir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: timeoutMs,
			maxBuffer: 64 * 1024 * 1024,
			env: { ...process.env, YARN_IGNORE_PATH: "1" },
		});
	} catch (e) {
		return typeof e?.stdout === "string" ? e.stdout : "";
	} finally {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			/* no-op */
		}
	}
}

/** Critical/high counts from `<manager> audit --json` output. 0/0 if unparsable. */
export function parseAuditCounts(manager, stdout) {
	try {
		let counts;
		if (manager === "yarn") {
			// JSON lines; the summary is the last one.
			const lines = String(stdout || "")
				.split("\n")
				.filter(Boolean);
			counts = JSON.parse(lines[lines.length - 1] || "{}").data
				?.vulnerabilities;
		} else {
			counts = JSON.parse(stdout || "{}").metadata?.vulnerabilities;
		}
		return {
			critical: Number(counts?.critical) || 0,
			high: Number(counts?.high) || 0,
		};
	} catch {
		return { critical: 0, high: 0 };
	}
}

// ─── Plan approvals ───
//
// An approved plan is injected into the agent's context labelled "approved",
// so the approval has to be something a repository cannot grant itself. The
// marker next to the plan (.claude/plans/<slug>.approved) is a file anyone
// can commit. The record that counts lives in the user's config directory and
// is bound to the plan's real path and its content: a plan that arrived with a
// clone, or that changed after it was approved, is not approved here.

export const PLAN_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function planApprovalsFile() {
	return join(configDir("badi"), "plan-approvals.json");
}

function readPlanApprovals() {
	try {
		const data = JSON.parse(readFileSync(planApprovalsFile(), "utf-8"));
		return data && typeof data === "object" && !Array.isArray(data) ? data : {};
	} catch {
		return {};
	}
}

function writePlanApprovals(data) {
	const file = planApprovalsFile();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
}

/** Identity of a plan file: its real path. null unless it is a regular file. */
function planKey(mdPath) {
	try {
		if (!lstatSync(mdPath).isFile()) return null;
		return realpathSync(mdPath);
	} catch {
		return null;
	}
}

/** Same identity for a plan file that may already be gone (deny / reset). */
function planKeyLoose(mdPath) {
	const key = planKey(mdPath);
	if (key) return key;
	try {
		return join(realpathSync(dirname(mdPath)), basename(mdPath));
	} catch {
		return resolve(mdPath);
	}
}

function planDigest(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/**
 * Local approval state of a plan file:
 *   "valid"   approved on this machine and unchanged since
 *   "stale"   approved on this machine, content changed afterwards
 *   "missing" never approved here, or not a regular file
 */
export function planApprovalState(mdPath) {
	const key = planKey(mdPath);
	if (!key) return { state: "missing" };
	const record = readPlanApprovals()[key];
	if (!record || typeof record.sha256 !== "string") return { state: "missing" };
	try {
		return record.sha256 === planDigest(key)
			? { state: "valid", approvedAt: record.approvedAt || null }
			: { state: "stale" };
	} catch {
		return { state: "missing" };
	}
}

/** Record the user's approval of the plan as it is right now. */
export function recordPlanApproval(mdPath) {
	const key = planKey(mdPath);
	if (!key) return false;
	const data = readPlanApprovals();
	data[key] = { sha256: planDigest(key), approvedAt: isoTimestamp() };
	writePlanApprovals(data);
	return true;
}

/** Forget the approval (deny / reset). */
export function removePlanApproval(mdPath) {
	const data = readPlanApprovals();
	const key = planKeyLoose(mdPath);
	if (!(key in data)) return false;
	delete data[key];
	writePlanApprovals(data);
	return true;
}
