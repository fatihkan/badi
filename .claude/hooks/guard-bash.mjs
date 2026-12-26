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
// only refuse more; a command too long for it to finish is refused as well. Both
// catch accidents; a shell can say the same thing in ways no reader of the text
// will recognise.

import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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
	aliasCommands,
	analyzeCommand,
	appendLog,
	expandedAlias,
	faultReason,
	gitCall,
	HARD_RULES,
	incidentLine,
	inputText,
	isProtectedBranch,
	isShellProgram,
	isTooMuch,
	logPath,
	projectRoot,
	pushPlan,
	readStdinJson,
	SOFT_RULES,
	shellOperands,
	shellText,
	spend,
	startBudget,
	TOO_MUCH_REASON,
	UNKNOWN,
	writeDecision,
} from "./_util.mjs";

const input = await readStdinJson();
const command = input.tool_input?.command || "";
if (!command) process.exit(0);

/** Never throws: a log that cannot be written changes no decision. */
function log(severity, message) {
	try {
		const line = incidentLine("GUARD-BASH", severity, message);
		appendLog(logPath("incident-log.md"), line);
	} catch {
		// not logged
	}
}

function block(severity, label, reason) {
	writeDecision("block", reason);
	log(severity, `${label}: ${command}`);
	process.exit(0);
}

const refuseHard = () =>
	block(
		"CRITICAL",
		"BLOCKED",
		"Dangerous command blocked. This operation could harm the system.",
	);

const refuseSoft = () =>
	block(
		"WARN",
		"SOFT BLOCK",
		"This command is potentially dangerous. Use a safer alternative.",
	);

const refuseSaved = () =>
	block(
		"WARN",
		"SOFT BLOCK",
		"This command is potentially dangerous. It downloads a file and runs it in one go. Download it, look at it, and run it with a separate command, or ask the user to run it.",
	);

/** Nobody has looked at all of the command: too much of it, or a fault here. */
function refuseUnchecked(e) {
	if (isTooMuch(e)) block("WARN", "TOO MUCH TO CHECK", TOO_MUCH_REASON);
	block("WARN", "COULD NOT BE CHECKED", faultReason(e));
}

// ─── Stage 1: the raw text (the rules are in _util.mjs) ───
try {
	if (HARD_RULES.some((rule) => rule.test(command))) refuseHard();
	if (SOFT_RULES.some((rule) => rule.test(command))) refuseSoft();
} catch (e) {
	refuseUnchecked(e);
}

// ─── Stage 2: the same actions in other spellings ───
// Only reached by a command that stage 1 let through. No rule here may be used
// to call something safe: a verdict is one of these or null for "nothing to add".

const HARD = 3; // never allowed
const SOFT = 2; // blocked with a hint to do it another way
const SAVED = 1; // the same, with a hint for a download that is saved and run

/** The path with every link on the way resolved, as far as it exists. */
function real(path) {
	if (!realPaths.has(path)) realPaths.set(path, resolveLinks(path));
	return realPaths.get(path);
}
const realPaths = new Map();

function resolveLinks(path) {
	spend(200);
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
function onlyGlob(segment) {
	for (let i = 0; i < segment.length; i++) {
		const close = { "[": "]", "(": ")" }[segment[i]];
		if (close) {
			i = segment.indexOf(close, i);
			if (i < 0) return false;
		} else if (!"*?.!@+^".includes(segment[i])) return false;
	}
	return true;
}

/**
 * The directory that `raw` (one target, as a pattern) is, or of which it is
 * everything; null for a pattern that picks some entries by name.
 */
function wholeDirectory(raw, cwd) {
	const segments = raw.split("/");
	const at = segments.findIndex((s) => GLOB.test(s));
	const fixed = shellText(
		(at < 0 ? segments : segments.slice(0, at)).join("/"),
	);
	const globs = at < 0 ? [] : segments.slice(at).filter(Boolean);
	if (!raw || !globs.every(onlyGlob)) return null;
	const path = resolve(cwd, fixed || (raw.startsWith("/") ? "/" : "."));
	// rm removes a link itself, but goes through one that has a path behind it.
	const follows = globs.length > 0 || raw.endsWith("/");
	return follows ? real(path) : join(real(dirname(path)), basename(path));
}

/** Is it the root directory, the home directory or a directory that holds it? */
function isRootOrHome(raw, cwd) {
	const target = wholeDirectory(raw, cwd);
	return target !== null && within(real(process.env.HOME || homedir()), target);
}

/** Is it the directory the command works in, or one that holds it? */
function isHereOrAbove(raw, cwd) {
	const target = wholeDirectory(raw, cwd);
	return target !== null && within(real(cwd), target);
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

const FIND_BY_NAME =
	/^-i?(name|path|wholename|regex|lname)$|^-(empty|samefile|inum)$/;
const FIND_BY_AGE = /^-([acm](time|min)|[acB]?newer|newer[aBcm][aBcmt])$/;
const FIND_BY_KIND = /^-(size|user|group|perm|links)$/; // not -type

/** Where a `find` starts to delete what it has found, or -1. */
const deletesAt = (tests) =>
	tests.findIndex(
		(t, i) =>
			t === "-delete" ||
			(/^-exec(dir)?$/.test(t) &&
				/^(.*\/)?g?(rm|unlink)$/.test(tests[i + 1] ?? "")),
	);

/** Does a test with this value hold for (nearly) everything there is? */
function holdsForAll(test, arg) {
	const value = shellText(arg?.p ?? "");
	if (onlyGlob(value)) return true;
	if (/path|wholename/.test(test)) {
		return value.split("/").every((s) => s === "." || onlyGlob(s));
	}
	if (test.endsWith("regex")) return /^(\\?\.\/)?\.[*+]$/.test(value);
	if (/^-(size|links)$/.test(test)) return /^(\+0\w?|-\d{8,}\w?)$/.test(value);
	if (test === "-perm") return /^[-+/]0+$/.test(value);
	if (test.endsWith("time")) return /^-\d{5,}$/.test(value);
	if (test.endsWith("min")) return /^-\d{8,}$/.test(value);
	if (/^-newer.t$/.test(test)) return /^(@0|1970\b.*)$/.test(value);
	if (test !== "-user") return false;
	// `-user "$USER"`, `-user $(whoami)`
	return (
		arg.vars.some((v) => /^(USER|LOGNAME)$/.test(v)) ||
		arg.subs.some((c) => c.name === "whoami" || c.name === "id")
	);
}

/**
 * For each word of a `find` expression: is it an argument of -exec, and is it in
 * a group with a `!` in front?
 */
function findContext(tests) {
	const groups = [];
	let command = false;
	return tests.map((t, i) => {
		const context = { command, negated: groups.includes(true) };
		if (command) command = t !== ";" && t !== "+";
		else if (/^-(exec|ok)(dir)?$/.test(t)) command = true;
		else if (t === "(") groups.push(/^(!|-not)$/.test(tests[i - 1] ?? ""));
		else if (t === ")") groups.pop();
		return context;
	});
}

/**
 * Where a `find` starts: "" for a specific directory, "root" for root or home,
 * "here" for the working directory, its parents or none given. `picks` says that
 * a test by name (or -empty) narrows down what it finds, `narrows` that this or
 * one by age, size, owner or mode does. Tests after the delete do not count.
 */
function findScope({ args, texts, cwd }) {
	const starts = [];
	let i = 0;
	for (; i < texts.length; i++) {
		if (/^-[Df]$/.test(texts[i])) {
			if (texts[i++] === "-f" && args[i]) starts.push(args[i].p);
		} else if (/^-([HLPXEdsx]+|O\d|-)$/.test(texts[i])) continue;
		else if (/^[-(!,]/.test(texts[i])) break;
		else starts.push(args[i].p);
	}
	const tests = texts.slice(i);
	const either = tests.some((t) => /^(-or?|,)$/.test(t));
	const end = deletesAt(tests);
	const before = end < 0 ? tests : tests.slice(0, end);
	const context = findContext(before);
	const has = (re, negated = false) =>
		!either &&
		before.some((t, k) => {
			if (!re.test(t) || context[k].command) return false;
			const not = context[k].negated || /^(!|-not)$/.test(before[k - 1] ?? "");
			if (not && !negated) return false;
			const value = k + 1 < before.length ? args[i + k + 1] : undefined;
			return t === "-empty" || !holdsForAll(t, value);
		});
	const picks = has(FIND_BY_NAME);
	// `! -newer x` is how one asks for what is older.
	const narrows = picks || has(FIND_BY_AGE, true) || has(FIND_BY_KIND);
	// `$X/` is `/` when X has no value.
	const places = (starts.length ? starts : ["."])
		.filter((p) => !(picks && p.includes(UNKNOWN)))
		.map((p) => p.replaceAll(UNKNOWN, ""));
	const is = (test) => places.some((p) => test(p, cwd));
	const place = is(isRootOrHome) ? "root" : is(isHereOrAbove) ? "here" : "";
	return { place, picks, narrows, deletes: end >= 0 };
}

/** How bad it is to delete whatever this `find` finds. */
function deletesFound({ place, picks, narrows }) {
	if (place === "root") return picks ? SOFT : HARD;
	return place === "here" && !narrows ? SOFT : null;
}

/** `find … -delete` and `find … -exec rm`. */
function checkFind(cmd) {
	const scope = findScope(cmd);
	return scope.deletes ? deletesFound(scope) : null;
}

/** `find … | xargs rm`: the same delete, when nothing in between picks. */
function checkFedRemove({ xargs, upstream }) {
	const from = upstream.at(-1);
	return xargs && from?.name === "find" ? deletesFound(findScope(from)) : null;
}

// ─── Downloads that are run, credentials that are sent ───

const HTTPIE = new Set(["http", "https", "xh", "xhs"]);
const DOWNLOADERS = new Set(["curl", "wget", "wget2", "aria2c", ...HTTPIE]);
const SENDERS = new Set([
	...["curl", "wget", "wget2", "nc", "ncat", "netcat", "socat"],
	...["scp", "sftp", "rsync", "ftp", "lftp", ...HTTPIE],
]);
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
	// `bash -c "$(cat i.sh)"` with an i.sh that was downloaded.
	if (code?.subs.some((c) => c.name === "cat" && passesDownload(c, saved)))
		return true;
	// With a script of its own it only reads the download as data, unless the
	// script is what was read: `while read l; do sh -c "$l"; done`.
	const own = code ?? (xargs ? file : undefined);
	const runsInput = own ? own.p.startsWith(UNKNOWN) : !file;
	return runsInput && upstream.some((c) => passesDownload(c, saved));
}

/** `curl … > >(bash)`: the shell reads what the download prints. */
const feedsShell = ({ name, redirs }) =>
	DOWNLOADERS.has(name) &&
	redirs.some(
		(r) =>
			r.op.includes(">") &&
			r.subs.some((c) => {
				if (!isShellProgram(c.name)) return false;
				const { code, file } = shellOperands(c);
				return !code && !file;
			}),
	);

/**
 * What each interpreter takes on its command line: `code` (an option with the
 * program), `other` (options after which it runs neither a file nor its input)
 * and `value` (options that take the next word).
 */
const INTERPRETERS = {
	python: {
		code: /^-[bBdEiIOPqsSuvx]*c(.*)$/s,
		other: /^(-[bBdEiIOPqsSuvx]*[mVh?]|--(version|help))/,
		value: /^(-[bBdEiIOPqsSuvx]*[WX]|--check-hash-based-pycs)$/,
	},
	node: {
		code: /^(?:-e|-p|-pe|--eval|--print)(?:=(.*))?$/s,
		other: /^(-[cvh]$|--(check|version|help|test|run|v8-options)\b)/,
		value:
			/^(-[rC]|--(require|import|(experimental-)?loader|conditions|title))$/,
	},
	perl: {
		code: /^-[acfglnpsStTuUwWX0-9]*[eE](.*)$/s,
		other: /^-[acfglnpsStTuUwWX0-9]*[vVhc]/,
		value: /^-I$/,
	},
	ruby: {
		code: /^-[alnpswWU0-9]*e(.*)$/s,
		other: /^(-[alnpswWU0-9]*[vhc]|--(version|help|copyright))/,
		value: /^-[rICEK]$/,
	},
	php: {
		code: /^-[rBRE](.*)$/s,
		other: /^(-[fFvimhlsSw]|--(version|help|ini|r[fcezi]\b))/,
		value: /^-[dcz]$/,
	},
};
const STDIN = /^(-|\/dev\/(stdin|fd\/0))$/;

/** Does an interpreter run what a download prints? */
function interpretsDownload(cmd, saved) {
	const { name, args, texts, redirs, upstream } = cmd;
	const m = /^(python|pypy|node(?:js)?|perl|ruby|php)[\d.]*$/.exec(name);
	if (!m) return false;
	const kind = { pypy: "python", nodejs: "node" }[m[1]] ?? m[1];
	const { code, other, value } = INTERPRETERS[kind];
	for (let i = 0; i < texts.length; i++) {
		if (STDIN.test(texts[i])) break;
		if (texts[i] === "--") {
			if (kind === "php" || !args[i + 1]) break;
			return false;
		}
		// `python3 <(curl …)`
		if (!texts[i].startsWith("-"))
			return args[i].p === UNKNOWN && hasDownload(args[i].subs);
		const given = code.exec(texts[i]);
		if (given) {
			// `python3 -c "$(curl …)"`
			const at = given[1] ? i : i + 1;
			const text = given[1] || (args[at]?.p ?? "");
			return text.startsWith(UNKNOWN) && hasDownload(args[at].subs);
		}
		if (other.test(texts[i])) return false;
		if (value.test(texts[i])) i++;
	}
	// `python3 - <<EOF` runs that text, whatever is piped into it.
	const own = redirs.filter((r) => r.op.startsWith("<"));
	if (!own.length) return upstream.some((c) => passesDownload(c, saved));
	return own.some(
		(r) =>
			hasDownload(r.subs) ||
			r.targets.some((t) => saved.has(posix.normalize(t))),
	);
}

// ─── A download that is saved first and run later in the same line ───

/** Values of an option given as `-x v`, `-xv`, `--long v` or `--long=v`. */
function optionValues(texts, letter, long, withValue) {
	const values = [];
	for (let i = 0; i < texts.length; i++) {
		const t = texts[i];
		const [, name, value] = /^--([\w-]+)(?:=(.*))?$/s.exec(t) ?? [];
		if (name) {
			if (name === long) values.push(value ?? texts[++i] ?? "");
		} else if (/^-./.test(t)) {
			const at = [...t].findIndex((c, k) => k > 0 && withValue.includes(c));
			if (at < 0) continue;
			const given = t.slice(at + 1) || (texts[++i] ?? "");
			if (t[at] === letter) values.push(given);
		}
	}
	return values;
}

const operandsOf = (texts) => texts.filter((t) => !/^-./.test(t));
const WGET_SHORT_WITH_VALUE = "aABDeiIloOPQRtTUwX";

/** Files a command puts a download in, as absolute paths. */
function savedAt(cmd, before) {
	const { name, texts, upstream, cwd } = cmd;
	const at = (dir, files) =>
		files
			.filter((f) => f && f !== "-" && !f.startsWith("/dev/"))
			.map((f) => resolve(cwd, dir, f));
	const direct = DOWNLOADERS.has(name);
	const files = [];
	if (direct || hasDownload(upstream)) files.push(...at("", filesWritten(cmd)));
	if (name === "tee" && hasDownload(upstream)) files.push(...at("", texts));
	if (direct) {
		const remote = texts
			.filter((t) => /^[^-].*\//.test(t))
			.map((t) => basename(t.replace(/[?#].*$/s, "")));
		if (name === "curl") {
			const value = CURL_SHORT_WITH_VALUE;
			const dir = optionValues(texts, "", "output-dir", value).at(-1) ?? "";
			files.push(...at(dir, optionValues(texts, "o", "output", value)));
			const named = texts.some((t) =>
				/^(--remote-name|-[^-AbcCdDeEFHhKmoPQrtTuUwxXyYz]*O)/.test(t),
			);
			if (named) files.push(...at(dir, remote));
		} else if (name.startsWith("wget")) {
			const value = WGET_SHORT_WITH_VALUE;
			const dir =
				optionValues(texts, "P", "directory-prefix", value).at(-1) ?? "";
			const named = optionValues(texts, "O", "output-document", value);
			files.push(...at("", named), ...(named.length ? [] : at(dir, remote)));
		} else {
			// httpie's `-d` takes no value.
			const aria = name === "aria2c";
			const value = aria ? "do" : "o";
			const dir = optionValues(texts, "d", "dir", value).at(-1) ?? "";
			const named = optionValues(texts, "o", aria ? "out" : "output", value);
			files.push(...at(aria ? dir : "", named));
			if (aria) files.push(...at(dir, remote));
		}
	}
	if (/^(cp|mv|install|ln)$/.test(name) && before.size) {
		const paths = operandsOf(texts);
		const to = paths.pop();
		for (const from of paths) {
			if (!before.has(resolve(cwd, from))) continue;
			files.push(...at("", [to]), ...at(to, [basename(from)]));
		}
	}
	return files;
}

/** Does this command run one of the files in `files`? */
function runsSaved(cmd, files) {
	const { name, word, args, texts, redirs, cwd } = cmd;
	if (!files.size) return false;
	const has = (path) => files.has(resolve(cwd, path));
	const prints = (subs) =>
		subs?.some((c) => c.name === "cat" && c.texts.some(has));
	if (word.includes("/") && has(word)) return true;
	if (name === "source" || name === ".")
		return has(texts[0] ?? "") || prints(args[0]?.subs);
	if (name === "eval") return args.some((a) => prints(a.subs));
	if (!isShellProgram(name)) return false;
	const { code, file } = shellOperands(cmd);
	if (code) return prints(code.subs);
	if (file) {
		// `bash -n` only checks the syntax.
		const checks = texts
			.slice(0, args.indexOf(file))
			.some((t) => /^-[a-z]*n[a-z]*$/.test(t));
		return !checks && (has(shellText(file.p)) || prints(file.subs));
	}
	return redirs.some((r) => r.op === "<" && r.targets.some(has));
}

const CURL_DATA = /^--(data(-ascii|-binary|-urlencode)?|json|url-query)$/;
const CURL_SHORT_WITH_VALUE = "AbcCdDeEFHhKmoPQrtTuUwxXyYz";

/** Options that name a file, for which curl also takes a shortened name. */
const CURL_FILES = [
	...["--data", "--data-ascii", "--data-binary", "--data-urlencode", "--json"],
	...["--url-query", "--form", "--upload-file", "--config", "--variable"],
	...["--header", "--proxy-header", "--cookie"],
];

/**
 * Files that a curl or wget command sends (`files`), and those it takes options,
 * headers, variables or addresses from (`others`).
 */
function uploads({ name, texts }) {
	const files = [];
	const others = [];
	const take = (given = "", value = "") => {
		const short = !given.startsWith("--") || given.length < 6;
		const option =
			short || CURL_FILES.includes(given)
				? given
				: (CURL_FILES.find((o) => o.startsWith(given)) ?? given);
		if (option === "-K" || option === "--config") others.push(value);
		else if (/^(-H|--header|--proxy-header)$/.test(option)) {
			if (value.startsWith("@")) others.push(value.slice(1));
		} else if (option === "--variable") {
			const m = /^[^=@]*@(.*)$/s.exec(value);
			if (m) others.push(m[1]);
		} else if (/^(-b|--cookie)$/.test(option) && !value.includes("="))
			others.push(value);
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
			else if (/^--(input-file|config)$/.test(option)) others.push(given ?? "");
		} else if (name === "curl" && /^-./.test(t)) {
			const at = [...t].findIndex(
				(c, k) => k > 0 && CURL_SHORT_WITH_VALUE.includes(c),
			);
			if (at > 0) take(`-${t[at]}`, t.slice(at + 1) || texts[++i]);
		}
	}
	if (name.startsWith("wget"))
		others.push(...optionValues(texts, "i", "", WGET_SHORT_WITH_VALUE));
	const plain = (list) => list.map((f) => f.replace(/^"|"$/g, ""));
	return { files: plain(files), others: plain(others) };
}

/** `.env.example` and its like show the names of settings, not their values. */
function isExample(name) {
	if (!/\.(example|sample|template)$/i.test(name)) return false;
	// Only the last `.env.` counts: tried from each one, this is quadratic.
	const starts = [...name.matchAll(/\.env(?=\.)/gi)];
	const last = name.slice(starts.at(-1)?.index ?? name.length);
	return /^\.env(\.[\w-]+)+$/i.test(last);
}

/**
 * An SSH private key under its usual name, or a .netrc: `id_ed25519`,
 * `id_rsa_work`, `id_rsa.bak`, `id_rsa*`, `if=.netrc`. Not `id_rsa.pub`, and not
 * other files whose name only starts that way (`id_rsa_notes.md`).
 */
const isPrivateKey = (text) =>
	/(^|[\\/=:])(id_(rsa|dsa|ecdsa|ed25519)[\w-]*|[._]netrc)(\.(bak|backup|old|orig))?\*?$/i.test(
		text,
	);

/** `.env`, `.env.local`, `server.pem`, `id.key`, `db.secret`, `id_rsa`, … */
function isCredentialFile(text) {
	const name = text.replace(/^.*[\\/]/, "");
	return (
		isPrivateKey(name) ||
		(/\.(env(rc)?|pem|key|secrets?)(?![a-z0-9])/i.test(name) &&
			!isExample(name))
	);
}

/** What is read out for a sender may have any ending: `.envrc`, `.keys`. */
const looksSecret = (text) =>
	/\.(env|pem|key|secret)/i.test(text) && !isExample(text);

const readsFrom = ({ redirs }, isSecret) =>
	redirs.some((r) => r.op === "<" && r.targets.some(isSecret));

/** A certificate or public key by its usual name: `fullchain.pem`, `my-ca.pem`. */
function isPublicPem(text) {
	const name = text.replace(/^.*[\\/]/, "");
	const usual =
		/^([\w.-]*[.-])?(fullchain|chain|cert|certificate|ca|ca-bundle|ca-cert|public|pub)\.pem$/i;
	// `key-cert.pem` holds both, as a rule, and so may one kept with the keys. A
	// `private-ca.pem` is the certificate of a private authority.
	return (
		usual.test(name) &&
		!/key|priv(?!ate-ca\b)|secret|combined|^id_|\.env/i.test(name) &&
		!/(^|[\\/])(private|secrets?|keys?)[\\/][^\\/]*$/i.test(text)
	);
}

/** What isCredentialFile() finds, less what is public and templates. */
const isSecretFile = (text) =>
	isCredentialFile(text) &&
	!isPublicPem(text) &&
	!/\.pub$|(^|[/._-])(example|sample|template|dist|tpl)([._-][^/]*)?$/i.test(
		text,
	);

/** Programs that print a file, some of them after a pattern or a program. */
const MORE_READERS = new Set([
	...["cut", "sort", "uniq", "strings", "nl", "tac", "rev", "hexdump", "paste"],
	...["bat", "batcat", "gunzip", "zcat", "bzip2", "xz", "zstd", "gpg", "fold"],
]);
const PATTERN_READERS =
	/^([efz]?grep|rg|ag|ack|sed|g?awk|mawk|nawk|jq|yq|tr|envsubst)$/;
const isJqValue = (t) => /^--(arg|argjson|slurpfile|rawfile)$/.test(t);

const namesSecret = (text) => /password|secret|token|key/i.test(text);

/** `env` and `printenv` print every variable, secrets included. */
const printsVariables = ({ name, texts }) =>
	(name === "printenv" && (!texts.length || texts.some(namesSecret))) ||
	(name === "env" && !texts.length);

/** Does one of READERS print a private key? Signing with one is no reading. */
function readsPrivateKey(cmd) {
	const { name, texts } = cmd;
	if (readsFrom(cmd, isPrivateKey)) return true;
	if (name === "openssl") {
		// `-in` is what it converts; with -pubout only the public half comes out.
		if (texts.includes("-pubout")) return false;
		return texts.some((t, i) => isPrivateKey(t) && texts[i - 1] === "-in");
	}
	const left = name === "zip" ? texts.indexOf("-x") : -1; // the rest stays out
	return (left < 0 ? texts : texts.slice(0, left)).some(
		(t, i) =>
			isPrivateKey(t) &&
			!t.startsWith("--exclude") &&
			texts[i - 1] !== "--exclude",
	);
}

const reading = new WeakMap(); // command -> does it print a credentials file?

function readsSecret(cmd) {
	if (!reading.has(cmd)) reading.set(cmd, findsSecret(cmd));
	return reading.get(cmd);
}

function findsSecret(cmd) {
	const { name, texts } = cmd;
	spend(texts.length);
	if (READERS.has(name))
		return (
			texts.some(looksSecret) ||
			readsFrom(cmd, looksSecret) ||
			readsPrivateKey(cmd)
		);
	// `$(< .env)` has no name.
	if (readsFrom(cmd, isSecretFile))
		return !name || MORE_READERS.has(name) || PATTERN_READERS.test(name);
	const operands = operandsOf(texts);
	if (!PATTERN_READERS.test(name))
		return MORE_READERS.has(name) && operands.some(isSecretFile);
	// The pattern of a grep, a sed or a jq is no file: `jq .key a.json`.
	const given = texts.some((t) => /^(-[ef]|--(regexp|file)\b)/.test(t));
	const skip = given ? 0 : 1 + 2 * texts.filter(isJqValue).length;
	return operands.slice(skip).some(isSecretFile);
}

/** A credentials file, or a secret in a variable, on its way to the network. */
function leaksCredentials(cmd) {
	const { name, args, texts, redirs, upstream } = cmd;
	if (!SENDERS.has(name)) return false;
	if (name === "scp" || name === "rsync") return copiesSecret(cmd);
	const says = (c) =>
		printsVariables(c) ||
		((c.name === "echo" || c.name === "printf") &&
			c.args.some(
				(a) =>
					a.vars.some(namesSecret) ||
					a.subs.some(
						(s) => readsSecret(s) || [s.name, ...s.texts].some(namesSecret),
					),
			));
	// `-H "Authorization: Bearer $(cat api.key)"` is how one logs in.
	const login = (i) =>
		/^(-H|-u|--header|--user)$/.test(texts[i - 1] ?? "") ||
		/^(-[Hu]|--(header|user)=)/.test(texts[i]) ||
		(HTTPIE.has(name) &&
			(/^(-a|--auth)$/.test(texts[i - 1] ?? "") ||
				/^(--auth=|[\w-]+:(?!=))/.test(texts[i])));
	const given = uploads(cmd);
	return (
		given.files.some(isCredentialFile) ||
		given.others.some(isSecretFile) ||
		// `EXEC:'ssh -i id_rsa host'` logs in with the key.
		namedFiles(cmd).some(
			(f, i, all) =>
				isSecretFile(f) && !(isPrivateKey(f) && all[i - 1] === "-i"),
		) ||
		readsFrom(cmd, isCredentialFile) ||
		redirs.some(
			(r) =>
				(r.op.startsWith("<") && r.subs.some(readsSecret)) ||
				(r.op === "<<<" && r.vars.some(namesSecret)),
		) ||
		args.some((a, i) => a.subs.some(readsSecret) && !login(i)) ||
		upstream.some((c) => readsSecret(c) || says(c))
	);
}

/** Files the other clients are told to send, each in its own way. */
function namedFiles(cmd) {
	const { name, texts } = cmd;
	if (HTTPIE.has(name)) {
		// `@body`, `field@file`, `field=@file`, `field:=@file`
		return texts
			.filter((t) => !t.includes("://"))
			.map((t) => /^[^@]*@([^;]+)/s.exec(t)?.[1] ?? "");
	}
	if (/^(nc|ncat|netcat)$/.test(name)) {
		// `-e 'cat .env'`
		return texts.flatMap((t, i) =>
			/^(-\w*[ec]|--(sh-)?exec)$/.test(texts[i - 1] ?? "")
				? t.split(/\s+/)
				: [],
		);
	}
	if (name === "socat") {
		// `FILE:.env,rdonly`, `EXEC:"cat .env"`; `cert=x.pem` is an option.
		return texts.flatMap((t) => t.split(",")[0].split(/[:!\s]+/));
	}
	if (/^(l|s)?ftp$/.test(name)) {
		const scripts = [
			...inputText(cmd),
			...texts.filter((_, i) => /^-[ec]$/.test(texts[i - 1] ?? "")),
		];
		const puts = scripts
			.flatMap((text) => text.split(/[\n;]/))
			.filter((line) =>
				/^\s*-?(m?put|reput|send|append|mirror\s+-R)\b/.test(line),
			)
			.flatMap((line) => line.replace(/["']/g, "").trim().split(/\s+/));
		const at = name === "ftp" ? texts.indexOf("-u") : -1;
		return at < 0 ? puts : [...puts, ...texts.slice(at + 2)];
	}
	return [];
}

const RSYNC_WITH_VALUE = new RegExp(
	"^(-[a-zA-Z0-9]*[efTBM]|--(rsh|exclude|include|filter|exclude-from|" +
		"include-from|files-from|rsync-path|port|log-file|bwlimit|timeout|chmod|" +
		"chown|compare-dest|copy-dest|link-dest|partial-dir|temp-dir|suffix|" +
		"backup-dir|max-size|min-size|out-format|info|debug|password-file|" +
		"block-size|compress-level|compress-choice|remote-option|usermap|groupmap))$",
);
const SCP_WITH_VALUE = /^-[346ABCOpqRrTv]*[cDFiJloPSX]$/;
const isRemote = (path) =>
	/^[^/]*:/.test(path) && !/^[A-Za-z]:[\\/]/.test(path);

/** `scp` and `rsync` of a local credentials file to another machine. */
function copiesSecret({ name, args, texts }) {
	const withValue = name === "scp" ? SCP_WITH_VALUE : RSYNC_WITH_VALUE;
	const operands = [];
	for (let i = 0; i < texts.length; i++) {
		if (withValue.test(texts[i])) i++;
		else if (!/^-./.test(texts[i])) operands.push(i);
	}
	const to = texts[operands.pop()] ?? "";
	// `scp .env "$HOST"`: nobody uses scp to copy to a local place.
	const away = isRemote(to) || (name === "scp" && to.startsWith(UNKNOWN));
	if (!away) return false;
	return operands.some(
		(i) =>
			!isRemote(texts[i]) &&
			(isSecretFile(texts[i]) || args[i].subs.some(readsSecret)),
	);
}

// ─── Everything else ───

function checkGit(cmd) {
	const call = gitCall(cmd);
	if (!call) return null;
	const verdicts = [judgeGit(call)];
	for (const { cmd: meant, written } of aliasCommands(call)) {
		const next = gitCall(meant);
		// Of an alias that was there before, only its pushes are judged.
		if (next && (written || isPush(next))) verdicts.push(judgeGit(next));
	}
	return Math.max(0, ...verdicts);
}

const isPush = ({ sub }) => sub === "push" || sub === "send-pack";

/** `-c remote.origin.mirror=true` and `-c remote.origin.push=+main` */
const FORCING_SETTING = /^remote\..*\.(mirror=(true|yes|on|1)$|push=\+)/i;

function judgeGit(call) {
	const { sub, texts, args, settings } = call;
	if (sub === "rm") {
		// With --cached the files stay where they are.
		if (texts.includes("--cached")) return null;
		return checkRemove({ args, texts, cwd: call.dir });
	}
	if (sub === "config") {
		// An alias that stands for a forced push.
		const at = texts.findIndex((t) => /^alias\.[^=]+$/i.test(t));
		const value = at < 0 ? "" : (texts[at + 1] ?? "");
		if (!value || value.startsWith("!")) return null;
		const pushes = expandedAlias(value, [], call.dir)
			.map(gitCall)
			.filter((c) => c && isPush(c));
		return Math.max(0, ...pushes.map(judgeGit));
	}
	if (isPush(call)) {
		// Which pushes with --force-with-lease go too far is for branch-guard.
		const { updates, plainForce } = pushPlan(texts, "");
		if (updates.some((u) => u.remove && isProtectedBranch(u.dst))) return HARD;
		if (!plainForce)
			return settings.some((s) => FORCING_SETTING.test(s)) ? SOFT : null;
		return updates.some((u) => /^(main|master)$/.test(u.dst)) ? HARD : SOFT;
	}
	// git takes a long option cut short: `--har`.
	if (sub === "reset" && texts.some((t) => /^--ha(r|rd)?$/.test(t))) {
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
		const forced =
			has("f", "--force") ||
			options.some((t) => /^--fo(r|rc)?$/.test(t)) ||
			settings.some((s) => /^clean\.requireforce=(false|no|off|0)$/i.test(s));
		const removes = forced && short.includes("d");
		return removes && !has("n", "--dry-run") ? SOFT : null;
	}
	return null;
}

/** Writes by redirection to directories that belong to the system. */
function checkRedirects(cmd) {
	// posix: these are the names the shell uses, on Windows as well.
	const paths = filesWritten(cmd)
		.map((t) => posix.normalize(isAbsolute(t) ? t : posix.join(cmd.cwd, t)))
		.filter((t) => /^((\/private)?\/etc|\/usr|\/opt)\//i.test(t))
		.filter((t) => !inProject(t));
	if (paths.some((t) => /^(\/private)?\/etc\//i.test(t))) return HARD;
	return paths.length ? SOFT : null;
}

/** False when the project root cannot be told: that excuses nothing. */
function inProject(path) {
	try {
		return within(real(path), real(projectRoot()));
	} catch (e) {
		if (isTooMuch(e)) throw e;
		return false;
	}
}

/** Does a symbolic mode give everybody everything, or others the right to write? */
function symbolicMode(mode) {
	const rights = { u: new Set(), g: new Set(), o: new Set() };
	for (const clause of mode.split(",")) {
		const m = /^([ugoa]+)((?:[-+=][rwxXst]*)+)$/.exec(clause);
		if (!m) continue;
		const who = m[1].includes("a") ? "ugo" : m[1];
		for (const [, op, letters] of m[2].matchAll(/([-+=])([rwxXst]*)/g)) {
			for (const w of new Set(who)) {
				if (op === "=") rights[w].clear();
				for (const r of new Set(letters)) {
					if (op === "-") rights[w].delete(r);
					else rights[w].add(r);
				}
			}
		}
	}
	const everything = (set) => ["r", "w", "x"].every((r) => set.has(r));
	return {
		all: Object.values(rights).every(everything),
		othersWrite: rights.o.has("w"),
	};
}

function checkChmod(texts) {
	const mode = texts.find((t) => !/^-/.test(t)) ?? "";
	const { all, othersWrite } = symbolicMode(mode);
	if (/^(0*[0-7])?777/.test(mode) || all) return HARD;
	const recursive = texts.some((t) => /^(-\w*R|--rec)/.test(t));
	const writable = othersWrite || /^[0-7]*[2367]$/.test(mode);
	return recursive && writable ? SOFT : null;
}

const NPM_WITH_VALUE =
	/^(-[cCw]|--(call|workspace|prefix|registry|cache|userconfig|script-shell|loglevel|tag|otp))$/;

/** What `npm exec` fetches and runs: `--package` and the first operand. */
function npmPackages(texts) {
	const packages = [];
	for (let i = 0; i < texts.length; i++) {
		const t = texts[i];
		const given = /^(?:-p|--package)(?:=(.*))?$/s.exec(t);
		if (given) packages.push(given[1] ?? texts[++i] ?? "");
		else if (NPM_WITH_VALUE.test(t)) i++;
		else if (t === "--" || !t.startsWith("-")) {
			packages.push((t === "--" ? texts[i + 1] : t) ?? "");
			break;
		}
	}
	return packages;
}

/** `-c 'rimraf dist'`, `--call='…; rm x'` */
const callsRemove = (texts) =>
	texts.some((t, i) => {
		const line = /^(-c|--call)$/.test(texts[i - 1] ?? "")
			? t
			: (/^--call=(.*)$/s.exec(t)?.[1] ?? "");
		return /(?:^|[;&|])\s*(?:[\w./-]*\/)?(?:rm|rimraf)(?:\s|$)/.test(line);
	});

/** `npx --yes rm`, also as `npm exec --yes`. */
function runsPackagedRemove(name, texts) {
	if (!texts.some((t) => /^(-y|--yes(=true)?)$/.test(t))) return false;
	if (name === "npx")
		return (
			texts.some((t) => /^([^-].*[-/])?(rm|rimraf)([-@]|$)/.test(t)) ||
			callsRemove(texts)
		);
	const sub = texts.findIndex((t) => !t.startsWith("-")); // `npm --yes exec`
	if (name !== "npm" || !/^(exec|x)$/.test(texts[sub])) return false;
	const rest = texts.slice(sub + 1);
	// `rimraf@5`, `npm:rimraf`, `isaacs/rimraf`, `node_modules/.bin/rimraf`
	const remove = /(^|[/:])(rm|rimraf)([@/].*)?$/;
	return npmPackages(rest).some((t) => remove.test(t)) || callsRemove(rest);
}

/**
 * The verdict on one program that the command starts. `saved` holds every name a
 * download gets somewhere in the command, `files` the paths it has by now.
 */
function check(cmd, saved, files) {
	const { name, texts, sudo } = cmd;
	spend(texts.length + cmd.upstream.length * 4);
	if (runsDownload(cmd, saved) || leaksCredentials(cmd)) return HARD;
	if (feedsShell(cmd) || interpretsDownload(cmd, saved)) return HARD;
	if (/^(mkfs(\.|$)|mke2fs$|newfs(_|$))/.test(name)) return HARD;
	if (name === "dd") {
		const device = /^of=\/dev\/(?!(null|stdout|stderr|fd\/\d+)$)/i;
		if (texts.some((t) => device.test(t))) return HARD;
	}
	const own = {
		rm: () => Math.max(checkRemove(cmd), checkFedRemove(cmd)),
		find: () => checkFind(cmd),
		git: () => checkGit(cmd),
		chmod: () => checkChmod(texts),
	};
	const removed = Object.hasOwn(own, name) ? own[name]() : null;
	const written = checkRedirects(cmd);
	if (removed || written) return Math.max(removed, written);
	if (sudo && /^(rm|chmod|chown)$/.test(name)) return SOFT;
	if (runsPackagedRemove(name, texts)) return SOFT;
	return runsSaved(cmd, files) ? SAVED : null;
}

let worst = 0;
let cmds = null;
let failure = null;
try {
	startBudget();
	cmds = analyzeCommand(command, input.cwd || process.cwd());
	const saved = new Set(cmds.flatMap(savedDownloads));
	const files = new Set();
	for (const cmd of cmds) {
		try {
			worst = Math.max(worst, check(cmd, saved, files));
			for (const file of savedAt(cmd, files)) files.add(file);
		} catch (e) {
			// One program that cannot be judged does not excuse the others.
			if (isTooMuch(e)) throw e;
			failure ??= e;
		}
	}
} catch (e) {
	failure = e;
}
if (worst === HARD) refuseHard();
if (worst === SOFT) refuseSoft();
if (worst === SAVED) refuseSaved();
if (failure) refuseUnchecked(failure);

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

// Writes outside the project: named, so that the log says what to look at. Not
// the temp directories, where throwaway files belong, and not the devices that
// keep nothing. A command that could not be read is searched as text.
const NOT_A_FILE = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
const TEMP = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

function outsideWrites() {
	const targets = cmds
		? cmds.flatMap(filesWritten)
		: [...command.matchAll(/>\s*(\/[^\s;|&)'"]*)/g)].map((m) => m[1]);
	const files = targets
		.filter((t) => t.startsWith("/"))
		.map((t) => posix.normalize(t))
		.filter((t) => !NOT_A_FILE.test(t));
	if (!files.length) return [];
	const root = projectRoot();
	const own = [root, real(root), ...TEMP, tmpdir(), real(tmpdir())];
	const outside = files.filter((t) => !own.some((dir) => within(t, dir)));
	return [...new Set(outside)];
}

let outside = [];
try {
	outside = outsideWrites();
} catch {
	// The budget is used up: a warning is not worth more of it.
}
if (outside.length) {
	log("WARN", `WRITE OUTSIDE PROJECT: ${outside.join(", ")} | ${command}`);
}

process.exit(0);
