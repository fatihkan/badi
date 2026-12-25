#!/usr/bin/env node
// Badi v1.27+ defensive fail-safe (#162): runtime errors -> exit 0; set BADI_HOOK_DEBUG=1 for stderr.
const _badiFailSafe = (e) => {
	if (process.env.BADI_HOOK_DEBUG) {
		try {
			process.stderr.write(`[badi-hook] ${e?.message || e}\n`);
		} catch {}
	}
	process.exit(0);
};
process.on("uncaughtException", _badiFailSafe);
process.on("unhandledRejection", _badiFailSafe);

// Badi - Bash Security Guard (PreToolUse)
// Refuses commands that destroy or leak things nobody meant to touch, in two
// stages. Stage 1 matches the raw text; what it refuses stays refused, also in
// quotes, comments and here-documents. Stage 2 reads the command
// (analyzeCommand in _util.mjs) for the same actions in other spellings, and can
// only refuse more. Both catch accidents; a shell can say the same thing in ways
// no reader of the text will recognise.

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	posix,
	relative,
	resolve,
	sep,
} from "node:path";
import {
	analyzeCommand,
	appendLog,
	gitCall,
	incidentLine,
	isProtectedBranch,
	isShellProgram,
	logPath,
	projectRoot,
	pushPlan,
	readStdinJson,
	shellOperands,
	shellText,
	UNKNOWN,
	writeDecision,
} from "./_util.mjs";

const input = await readStdinJson();
const command = input.tool_input?.command || "";
if (!command) process.exit(0);

const incidentLog = logPath("incident-log.md");

function log(severity, message) {
	appendLog(incidentLog, incidentLine("GUARD-BASH", severity, message));
}

// ─── Stage 1: HARD BLOCKS (never allowed) ───
const HARD_BLOCKS = [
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

for (const re of HARD_BLOCKS) {
	if (re.test(command)) {
		log("CRITICAL", `BLOCKED: ${command}`);
		writeDecision(
			"block",
			"Dangerous command blocked. This operation could harm the system.",
		);
		process.exit(0);
	}
}

// ─── Stage 1: SOFT BLOCKS (block with a warning) ───
const SOFT_BLOCKS = [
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

for (const re of SOFT_BLOCKS) {
	if (re.test(command)) {
		log("WARN", `SOFT BLOCK: ${command}`);
		writeDecision(
			"block",
			"This command is potentially dangerous. Use a safer alternative.",
		);
		process.exit(0);
	}
}

// ─── Stage 2: the same actions in other spellings ───
// Only reached by a command that stage 1 let through. No rule here may be used
// to call something safe: a verdict is HARD, SOFT or null for "nothing to add".

const HARD = 2; // never allowed
const SOFT = 1; // blocked with a hint to do it another way

/** The path with every link on the way resolved, as far as it exists. */
function real(path) {
	try {
		return realpathSync(path);
	} catch {
		const parent = dirname(path);
		return parent === path ? path : join(real(parent), basename(path));
	}
}

/** True when `path` is `dir` or below it. */
function within(path, dir) {
	const rel = relative(dir, path);
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const GLOB = /(^|[^\\])[*?[(]/;
/** A glob without a fixed character: `*`, `.*`, `[a-z]*`, `!(x)`. */
const onlyGlob = (segment) =>
	!segment.replace(/\[[^\]]*\]|\([^)]*\)|[*?.!@+^]/g, "");

/**
 * Is this the root directory, the home directory, a directory that holds it, or
 * everything in one of them? `raw` is one target of a delete, as a pattern.
 */
function isRootOrHome(raw, cwd) {
	const segments = raw.split("/");
	const at = segments.findIndex((s) => GLOB.test(s));
	const fixed = shellText(
		(at < 0 ? segments : segments.slice(0, at)).join("/"),
	);
	const globs = at < 0 ? [] : segments.slice(at).filter(Boolean);
	if (!raw || !globs.every(onlyGlob)) return false;
	const path = resolve(cwd, fixed || (raw.startsWith("/") ? "/" : "."));
	// rm removes a link itself, but goes through one that has a path behind it.
	const follows = globs.length > 0 || raw.endsWith("/");
	const target = follows
		? real(path)
		: join(real(dirname(path)), basename(path));
	return within(real(process.env.HOME || homedir()), target);
}

/** A delete with -r and -f in any spelling, or with -r alone of root or home. */
function checkRemove({ args, texts, cwd }) {
	let recursive = false;
	let force = false;
	const targets = [];
	const end = texts.indexOf("--");
	args.forEach((arg, i) => {
		const t = texts[i];
		if (i === end) return;
		if (!/^-./.test(t) || (end >= 0 && i > end)) targets.push(arg.p);
		else {
			const long = t.startsWith("--");
			recursive ||= (long ? /^--r/ : /r/i).test(t);
			force ||= (long ? /^--f/ : /f/i).test(t);
		}
	});
	if (!recursive || !targets.length) return null;
	const fatal = targets.some((target) => {
		if (!target.includes(UNKNOWN)) return isRootOrHome(target, cwd);
		// `$X/*` is `/*` when X has no value.
		return force && isRootOrHome(target.replaceAll(UNKNOWN, ""), cwd);
	});
	if (fatal) return HARD;
	return force ? SOFT : null;
}

// ─── Downloads that are run, credentials that are sent ───

const DOWNLOADERS = new Set(["curl", "wget", "wget2"]);
const SENDERS = new Set([...DOWNLOADERS, "nc", "ncat", "netcat"]);
const READERS = new Set([
	...["cat", "head", "tail", "less", "more", "base64", "xxd", "od", "gzip"],
	...["tar", "zip", "openssl", "tee", "dd"],
]);
const hasDownload = (cmds) => cmds?.some((c) => DOWNLOADERS.has(c.name));
const filesWritten = (cmd) =>
	cmd.redirs.filter((r) => r.op.includes(">")).flatMap((r) => r.targets);

/** Names a download is saved under in this command: `-o x`, `> x`, `tee x`. */
function savedDownloads(cmd) {
	const { name, texts, upstream } = cmd;
	const direct = DOWNLOADERS.has(name);
	if (!direct && !hasDownload(upstream)) return [];
	const files = filesWritten(cmd);
	if (name === "tee") files.push(...texts);
	if (direct) {
		for (const [i, t] of texts.entries()) {
			const m = /^(?:-\w*[oO]|--output(?:-document)?(?==|$))=?(.*)$/.exec(t);
			if (m) files.push(m[1] || (texts[i + 1] ?? ""));
			if (/^[^-].*\//.test(t)) files.push(basename(t));
		}
	}
	return files
		.filter((f) => /[^-]/.test(f) && !f.startsWith("/dev/"))
		.map((f) => posix.normalize(f));
}

/** Does what this command prints come from a download? */
const passesDownload = (cmd, saved) =>
	DOWNLOADERS.has(cmd.name) ||
	cmd.args.some((a) => hasDownload(a.subs)) ||
	[...cmd.texts, ...cmd.redirs.flatMap((r) => r.targets)].some((t) =>
		saved.has(posix.normalize(t)),
	);

/** A shell that runs what a download prints, whichever way it gets there. */
function runsDownload(cmd, saved) {
	const { name, args, redirs, upstream, xargs } = cmd;
	if (name === "eval") return args.some((a) => hasDownload(a.subs));
	if (name === "source" || name === ".") return hasDownload(args[0]?.subs);
	if (!isShellProgram(name)) return false;
	const { code, file } = shellOperands(cmd);
	if (hasDownload(code?.subs) || hasDownload(file?.subs)) return true;
	if (redirs.some((r) => r.op.startsWith("<") && hasDownload(r.subs)))
		return true;
	// With a script of its own it only reads the download as data, unless the
	// script is what was read: `while read l; do sh -c "$l"; done`.
	const own = code ?? (xargs ? file : undefined);
	const runsInput = own ? own.p.startsWith(UNKNOWN) : !file;
	return runsInput && upstream.some((c) => passesDownload(c, saved));
}

const CURL_DATA = /^--(data(-ascii|-binary|-urlencode)?|json|url-query)$/;
const CURL_SHORT_WITH_VALUE = "AbcCdDeEFHhKmoPQrtTuUwxXyYz";

/** Files that a curl or wget command sends. */
function uploads({ name, texts }) {
	const files = [];
	const take = (option, value = "") => {
		if (option === "-T" || option === "--upload-file") {
			files.push(...value.replace(/^\{|\}$/g, "").split(","));
		} else if (option === "-F" || option === "--form") {
			const m = /^[^=]*=[@<](.*)$/s.exec(value);
			if (m) files.push(...m[1].split(";")[0].split(","));
		} else if (option === "-d" || CURL_DATA.test(option)) {
			const m = /^[^@=]*@(.*)$/s.exec(value);
			if (m) files.push(m[1]);
		}
	};
	for (let i = 0; i < texts.length; i++) {
		const t = texts[i];
		if (t.startsWith("--")) {
			const [, option, value] = /^(--[\w-]+)(?:=(.*))?$/s.exec(t) ?? [];
			const given = value ?? texts[i + 1];
			if (name === "curl") take(option, given);
			else if (/^--(post|body)-file$/.test(option)) files.push(given ?? "");
		} else if (name === "curl" && /^-./.test(t)) {
			const at = [...t].findIndex(
				(c, k) => k > 0 && CURL_SHORT_WITH_VALUE.includes(c),
			);
			if (at > 0) take(`-${t[at]}`, t.slice(at + 1) || texts[++i]);
		}
	}
	return files.map((f) => f.replace(/^"|"$/g, ""));
}

/** `.env.example` and its like show the names of settings, not their values. */
const isExample = (name) =>
	/\.env(\.[\w-]+)*\.(example|sample|template)$/i.test(name);

/** `.env`, `.env.local`, `server.pem`, `id.key`, `db.secret`, … */
function isCredentialFile(text) {
	const name = text.replace(/^.*[\\/]/, "");
	return (
		/\.(env(rc)?|pem|key|secrets?)(?![a-z0-9])/i.test(name) && !isExample(name)
	);
}

/** What is read out for a sender may have any ending: `.envrc`, `.keys`. */
const looksSecret = (text) =>
	/\.(env|pem|key|secret)/i.test(text) && !isExample(text);

const readsFrom = ({ redirs }, isSecret) =>
	redirs.some((r) => r.op === "<" && r.targets.some(isSecret));

/** A credentials file, or a secret in a variable, on its way to the network. */
function leaksCredentials(cmd) {
	if (!SENDERS.has(cmd.name)) return false;
	const reads = (c) =>
		READERS.has(c.name) &&
		(c.texts.some(looksSecret) || readsFrom(c, looksSecret));
	const secret = (text) => /password|secret|token|key/i.test(text);
	const says = (c) =>
		(c.name === "echo" || c.name === "printf") &&
		c.args.some(
			(a) =>
				a.vars.some(secret) ||
				a.subs.some((s) => reads(s) || [s.name, ...s.texts].some(secret)),
		);
	// `-H "Authorization: Bearer $(cat api.key)"` is how one logs in.
	const login = (i) =>
		/^(-H|-u|--header|--user)$/.test(cmd.texts[i - 1] ?? "") ||
		/^(-[Hu]|--(header|user)=)/.test(cmd.texts[i]);
	return (
		uploads(cmd).some(isCredentialFile) ||
		readsFrom(cmd, isCredentialFile) ||
		cmd.args.some((a, i) => a.subs.some(reads) && !login(i)) ||
		cmd.upstream.some((c) => reads(c) || says(c))
	);
}

// ─── Everything else ───

function checkGit(cmd) {
	const call = gitCall(cmd);
	if (!call) return null;
	const { sub, texts, args } = call;
	if (sub === "rm") {
		// With --cached the files stay where they are.
		if (texts.includes("--cached")) return null;
		return checkRemove({ args, texts, cwd: call.dir });
	}
	if (sub === "push") {
		// Which pushes with --force-with-lease go too far is for branch-guard.
		const { updates, plainForce } = pushPlan(texts, "");
		if (updates.some((u) => u.remove && isProtectedBranch(u.dst))) return HARD;
		if (!plainForce) return null;
		return updates.some((u) => /^(main|master)$/.test(u.dst)) ? HARD : SOFT;
	}
	if (sub === "reset" && texts.includes("--hard")) {
		return texts.some((t) => t.startsWith("origin/")) ? HARD : SOFT;
	}
	if (sub === "clean") {
		const end = texts.indexOf("--");
		const options = end < 0 ? texts : texts.slice(0, end);
		// `-e` takes the rest of its word as a pattern.
		const short = options
			.map((t) => /^-(?!-)[^e]*/.exec(t)?.[0] ?? "")
			.join("");
		const has = (letter, long) =>
			short.includes(letter) || options.includes(long);
		const removes = has("f", "--force") && short.includes("d");
		return removes && !has("n", "--dry-run") ? SOFT : null;
	}
	return null;
}

/** Writes by redirection to directories that belong to the system. */
function checkRedirects(cmd) {
	const root = real(projectRoot());
	// posix: these are the names the shell uses, on Windows as well.
	const paths = filesWritten(cmd)
		.map((t) => posix.normalize(isAbsolute(t) ? t : posix.join(cmd.cwd, t)))
		.filter((t) => !within(real(t), root));
	if (paths.some((t) => /^(\/private)?\/etc\//i.test(t))) return HARD;
	return paths.some((t) => /^\/(usr|opt)\//i.test(t)) ? SOFT : null;
}

/** The verdict on one program that the command starts. */
function check(cmd, saved) {
	const { name, texts, sudo } = cmd;
	if (runsDownload(cmd, saved) || leaksCredentials(cmd)) return HARD;
	if (/^mkfs(\.|$)/.test(name)) return HARD;
	if (name === "dd") {
		const device = /^of=\/dev\/(?!(null|stdout|stderr|fd\/\d+)$)/i;
		if (texts.some((t) => device.test(t))) return HARD;
	}
	if (name === "chmod") {
		const mode = texts.find((t) => !/^-/.test(t)) ?? "";
		if (/^[0-7]?777/.test(mode)) return HARD;
	}
	const removed = name === "rm" ? checkRemove(cmd) : checkGit(cmd);
	const written = checkRedirects(cmd);
	if (removed || written) return Math.max(removed, written);
	if (sudo && /^(rm|chmod|chown)$/.test(name)) return SOFT;
	if (name === "npx" && texts.some((t) => t === "--yes" || t === "-y")) {
		if (texts.some((t) => /^([^-].*[-/])?(rm|rimraf)([-@]|$)/.test(t)))
			return SOFT;
	}
	return null;
}

let worst = 0;
try {
	const cmds = analyzeCommand(command, input.cwd || process.cwd());
	const saved = new Set(cmds.flatMap(savedDownloads));
	worst = Math.max(0, ...cmds.map((cmd) => check(cmd, saved)));
} catch {
	// It cannot be read: the decision of stage 1 stands.
}
if (worst === HARD) {
	log("CRITICAL", `BLOCKED: ${command}`);
	writeDecision(
		"block",
		"Dangerous command blocked. This operation could harm the system.",
	);
	process.exit(0);
}
if (worst === SOFT) {
	log("WARN", `SOFT BLOCK: ${command}`);
	writeDecision(
		"block",
		"This command is potentially dangerous. Use a safer alternative.",
	);
	process.exit(0);
}

// ─── LOG WARNINGS (not blocked, but recorded) ───
const LOG_WARNINGS = [
	/^rm\s+/i,
	/^mv\s+/i,
	/git\s+checkout\s+--/i,
	/git\s+stash\s+drop/i,
	/chmod\s+/i,
	/chown\s+/i,
	/npm\s+publish/i,
];

for (const re of LOG_WARNINGS) {
	if (re.test(command)) {
		log("INFO", `LOGGED: ${command}`);
		break;
	}
}

// Detect writes outside the project
const root = projectRoot();
if (/>\s*\//.test(command) && !command.includes(`> ${root}`)) {
	log("WARN", `WRITE OUTSIDE PROJECT: ${command}`);
}

process.exit(0);
