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

// Badi - Branch Guard (PreToolUse - Bash)
// Blocks direct commits on protected branches, and pushes that would rewrite,
// delete or bypass one. Publishing a protected branch as it is
// (`git push origin main` after a merge) is not blocked.
//
// Two stages: the first looks at the raw text and the branch that is checked
// out, and what it refuses stays refused. The second reads the command
// (analyzeCommand in _util.mjs), judges a push by the branch it goes to, and can
// only refuse more; a command too long for it to finish is refused as well.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	aliasCommands,
	analyzeCommand,
	appendLog,
	askGit,
	branchInPlace,
	effectiveBranchForCommit,
	FORCE_PUSH_RULE,
	faultReason,
	gitAnswer,
	gitCall,
	incidentLine,
	isGitCommit,
	isProtectedBranch,
	isTooMuch,
	isUnknownBranch,
	logPath,
	NO_ANSWER,
	NO_PLACE,
	pushPlan,
	readStdinJson,
	repositoryOf,
	resolveTargetDir,
	startBudget,
	stripHeredocs,
	switchTarget,
	TOO_MUCH_REASON,
	UNKNOWN,
	writeDecision,
} from "./_util.mjs";

const input = await readStdinJson();
const command = input.tool_input?.command || "";
if (!command) process.exit(0);

let baseDir; // where the command starts
const NO_COMMITS = ["main", "master", "production"];
const BRANCH = ["branch", "--show-current"];

const refusal = (entry, reason) => ({ entry, reason });

const refuseForce = (branch) =>
	refusal(
		`force push to '${branch}' blocked`,
		`'${branch}' is a protected branch; force push is not allowed.`,
	);

const refuseCommit = (branch) =>
	refusal(
		`direct commit to '${branch}' blocked: ${command}`,
		`'${branch}' is a protected branch. Direct commits are not allowed. Switch to a feature branch: git checkout -b feature/name`,
	);

// Refused as on a protected branch: it may be one.
const refuseUnsure = (branch) =>
	branch === NO_PLACE
		? refusal(
				`branch unknown, place unclear: ${command}`,
				"It cannot be told from the command which repository git works in, so the current branch is unknown. It may be a protected one, where this command is not allowed. Run git from inside the repository, without GIT_DIR or --git-dir, or ask the user to run it.",
			)
		: refusal(
				`branch unknown, git did not answer: ${command}`,
				"git did not answer in time, so the current branch is unknown. It may be a protected one, where this command is not allowed. Try again, or ask the user to run it.",
			);

// ─── Stage 1: the raw text and the branch that is checked out ───

function judgeText() {
	// Heredoc bodies are ignored when scanning for operations.
	const scan = stripHeredocs(command);
	const forced = FORCE_PUSH_RULE.test(scan);
	const commits = isGitCommit(scan);
	if (!forced && !commits) return null;
	// Evaluate the repo the command actually targets (cd/git -C), not just the
	// hook's own cwd.
	const baseBranch = gitAnswer(resolveTargetDir(command, baseDir), ...BRANCH);

	// Force push: block on main/master/release/* branches
	// --force | --force-with-lease | -f flag (finding #8).
	if (forced) {
		if (baseBranch === NO_ANSWER) return refuseUnsure(baseBranch);
		if (
			baseBranch === "main" ||
			baseBranch === "master" ||
			/^release\//.test(baseBranch)
		) {
			return refuseForce(baseBranch);
		}
	}

	// Only block the git commit command on protected branches (heredoc bodies
	// stripped; tolerates git global options like `-C <path>` before `commit`).
	if (!commits) return null;

	// Do not block merge commits — git merge already creates a commit automatically
	if (/git\s+merge\b/.test(scan)) return null;

	// The branch the commit would actually land on: a `git switch -c`/`checkout -b`
	// earlier in the same compound command takes effect before the commit.
	const branch = effectiveBranchForCommit(command, baseBranch);
	if (branch === NO_ANSWER) return refuseUnsure(branch);
	return NO_COMMITS.includes(branch) ? refuseCommit(branch) : null;
}

// ─── Stage 2: what each git command in it does ───

// The branch of each repository as of the command being looked at: a
// `git switch -c` earlier in the same command line has taken effect by then.
// `branches` goes by directory alone. A command can also tell git where to look
// (GIT_DIR, --git-dir); `switches` has what was switched to under exactly the
// same settings. A branch that is protected in either view counts.
const branches = new Map();
const switches = new Map();
let placed = false; // was one of `switches` made with such settings?
let lostSwitch = false; // was there a switch in a repository git did not name?
let oneDirectory = false; // see worksInOneDirectory()

/**
 * Do all git calls of the command line work in the same directory, and does none
 * name another place? Then there is one repository, and its name does not matter.
 */
const worksInOneDirectory = (calls) =>
	calls.every(
		({ dir, place, unsure }) => dir === calls[0].dir && !place && !unsure,
	);

const keyOf = (dir) => (oneDirectory ? dir : repositoryOf(dir));

function branchByDirectory(dir) {
	const key = keyOf(dir);
	if (key === NO_ANSWER || lostSwitch) return NO_ANSWER;
	if (branches.has(key)) return branches.get(key);
	const branch = askGit(dir, ...BRANCH);
	// Git finds no branch in a file or a directory it cannot enter. That says
	// nothing about the other directories of the repository.
	if (branch) branches.set(key, branch);
	return branch;
}

const viewOf = ({ dir, place, unsure }) =>
	unsure ? "" : JSON.stringify(place ?? keyOf(dir));

/** The branches a git call may be on, the next one only looked up when needed. */
function* branchesAt(call) {
	yield branchByDirectory(call.dir);
	if (call.unsure) {
		yield NO_PLACE;
		return;
	}
	if (!call.place && !placed) return;
	const view = viewOf(call);
	if (switches.has(view)) {
		yield switches.get(view);
		return;
	}
	// The same repository under another name may have been switched.
	const suspect = (name) => isProtectedBranch(name) || isUnknownBranch(name);
	if ([...switches.values()].some(suspect)) yield NO_PLACE;
	yield call.place ? branchInPlace(call) : askGit(call.dir, ...BRANCH);
}

/** The branch a call switches to, looked up at `at`; undefined for none. */
function switchedTo(call, at) {
	const target = switchTarget(call);
	if (!target || target.name === "HEAD" || target.name === "@") return;
	let { name } = target;
	if (name === "-") name = askGit(at, "rev-parse", "--abbrev-ref", "@{-1}");
	// `git checkout README.md` restores a file and stays on the branch.
	if (
		call.sub === "checkout" &&
		!target.created &&
		existsSync(resolve(at.dir ?? at, name))
	) {
		const known = askGit(
			at,
			"for-each-ref",
			`refs/heads/${name}`,
			`refs/remotes/*/${name}`,
		);
		if (!known) return;
		if (known === NO_ANSWER) name = NO_ANSWER;
	}
	return name.replace(/^refs\/heads\//, "");
}

function followSwitch(call) {
	const { dir, place, unsure } = call;
	const name = switchedTo(call, dir);
	if (name !== undefined) {
		const key = keyOf(dir);
		// Any repository looked at from here on may be the one that was switched.
		if (key === NO_ANSWER) lostSwitch = true;
		else branches.set(key, name);
	}
	const there = place && !unsure ? switchedTo(call, place) : name;
	if (there === undefined) return;
	switches.set(viewOf(call), there);
	placed ||= Boolean(place) || unsure;
}

function judgePush(call) {
	for (const current of branchesAt(call)) {
		const refused = judgePushFrom(current, call.texts);
		if (refused) return refused;
	}
	return null;
}

function judgePushFrom(current, texts) {
	for (const { dst, src, force, remove } of pushPlan(texts, current).updates) {
		if (dst === "*") {
			if (!force && !remove) continue;
			return refusal(
				"forced push of every branch blocked",
				"This push would overwrite or delete protected branches as well. Name the branches to push.",
			);
		}
		// Would it be refused if the current branch is a protected one?
		const unsure = isUnknownBranch(dst)
			? force || remove || src !== dst
			: isUnknownBranch(src) && !force && !remove && NO_COMMITS.includes(dst);
		if (unsure) return refuseUnsure(current);
		// A name only the shell knows: a forced push may hit a protected one.
		if (dst.startsWith(UNKNOWN) && force) {
			return refusal(
				"forced push to an unknown branch blocked",
				"The branch this push overwrites cannot be told from the command. Write its name out.",
			);
		}
		if (!isProtectedBranch(dst)) continue;
		if (remove) {
			return refusal(
				`deletion of '${dst}' blocked`,
				`'${dst}' is a protected branch; it cannot be deleted by a push.`,
			);
		}
		if (force) return refuseForce(dst);
		if (src !== dst && NO_COMMITS.includes(dst)) {
			return refusal(
				`push of another branch onto '${dst}' blocked`,
				`'${dst}' is a protected branch. Pushing another branch onto it is not allowed. Push the feature branch and open a pull request.`,
			);
		}
	}
	return null;
}

function judgeCommands() {
	let merged = false;
	const isPush = (call) => call.sub === "push" || call.sub === "send-pack";
	const calls = analyzeCommand(command, baseDir)
		.map((cmd) => gitCall(cmd))
		.filter(Boolean)
		.map((call) => ({
			call,
			// `git pf` is a push as well when `pf` is an alias for one.
			meant: aliasCommands(call)
				.map((alias) => gitCall(alias.cmd))
				.filter(Boolean),
		}));
	oneDirectory = worksInOneDirectory(
		calls.flatMap(({ call, meant }) => [call, ...meant]),
	);
	for (const { call, meant } of calls) {
		for (const push of [call, ...meant].filter(isPush)) {
			const unsure = push.unsure || call.unsure;
			const refused = judgePush({ ...push, unsure });
			if (refused) return refused;
		}
		if (isPush(call)) continue;
		if (call.sub === "merge") {
			merged ||= !/^--(abort|quit)$/.test(call.texts[0] ?? "");
		} else if (call.sub === "commit") {
			// Do not block merge commits: this one concludes the merge before it.
			if (merged) continue;
			for (const branch of branchesAt(call)) {
				if (isUnknownBranch(branch)) return refuseUnsure(branch);
				if (NO_COMMITS.includes(branch)) return refuseCommit(branch);
			}
		} else {
			followSwitch(call);
		}
	}
	return null;
}

let refused = null;
try {
	baseDir = input.cwd || process.cwd();
	refused = judgeText();
	if (!refused) {
		startBudget();
		refused = judgeCommands();
	}
} catch (e) {
	// Too much of it to say that it does no harm, or a fault in the guard: either
	// way nobody has looked at all of the command.
	refused = isTooMuch(e)
		? refusal(`too much to check: ${command}`, TOO_MUCH_REASON)
		: refusal(`could not be checked: ${command}`, faultReason(e));
}
if (refused) {
	// First, so that nothing that fails while logging can take it back.
	writeDecision("block", refused.reason);
	try {
		appendLog(
			logPath("incident-log.md"),
			incidentLine("BRANCH-GUARD", "BLOCK", refused.entry),
		);
	} catch {
		// refused, but not logged
	}
}

process.exit(0);
