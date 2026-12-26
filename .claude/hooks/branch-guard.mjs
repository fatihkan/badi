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
	effectiveBranchForCommit,
	FORCE_PUSH_RULE,
	gitAnswer,
	gitCall,
	incidentLine,
	isGitCommit,
	isProtectedBranch,
	isTooMuch,
	logPath,
	NO_ANSWER,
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

const baseDir = input.cwd || process.cwd();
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
const refuseUnsure = () =>
	refusal(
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
		if (baseBranch === NO_ANSWER) return refuseUnsure();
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
	if (branch === NO_ANSWER) return refuseUnsure();
	return NO_COMMITS.includes(branch) ? refuseCommit(branch) : null;
}

// ─── Stage 2: what each git command in it does ───

// The branch of each repository as of the command being looked at: a
// `git switch -c` earlier in the same command line has taken effect by then.
const branches = new Map();

function branchAt(dir) {
	const key = repositoryOf(dir);
	if (!branches.has(key)) branches.set(key, askGit(dir, ...BRANCH));
	return branches.get(key);
}

function followSwitch(call) {
	const target = switchTarget(call);
	if (!target || target.name === "HEAD" || target.name === "@") return;
	const { dir } = call;
	let { name } = target;
	if (name === "-") name = askGit(dir, "rev-parse", "--abbrev-ref", "@{-1}");
	// `git checkout README.md` restores a file and stays on the branch.
	if (
		call.sub === "checkout" &&
		!target.created &&
		existsSync(resolve(dir, name))
	) {
		const known = askGit(
			dir,
			"for-each-ref",
			`refs/heads/${name}`,
			`refs/remotes/*/${name}`,
		);
		if (!known) return;
		if (known === NO_ANSWER) name = NO_ANSWER;
	}
	branches.set(repositoryOf(dir), name.replace(/^refs\/heads\//, ""));
}

function judgePush({ dir, texts }) {
	const current = branchAt(dir);
	for (const { dst, src, force, remove } of pushPlan(texts, current).updates) {
		if (dst === "*") {
			if (!force && !remove) continue;
			return refusal(
				"forced push of every branch blocked",
				"This push would overwrite or delete protected branches as well. Name the branches to push.",
			);
		}
		// Would it be refused if the current branch is a protected one?
		const unsure =
			dst === NO_ANSWER
				? force || remove || src !== dst
				: src === NO_ANSWER && !force && !remove && NO_COMMITS.includes(dst);
		if (unsure) return refuseUnsure();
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
	const isPush = (call) => call?.sub === "push" || call?.sub === "send-pack";
	for (const cmd of analyzeCommand(command, baseDir)) {
		const call = gitCall(cmd);
		if (!call) continue;
		// `git pf` is a push as well when `pf` is an alias for one.
		const meant = aliasCommands(call).map((alias) => gitCall(alias.cmd));
		for (const push of [call, ...meant].filter(isPush)) {
			const refused = judgePush(push);
			if (refused) return refused;
		}
		if (isPush(call)) continue;
		if (call.sub === "merge") {
			merged ||= !/^--(abort|quit)$/.test(call.texts[0] ?? "");
		} else if (call.sub === "commit") {
			// Do not block merge commits: this one concludes the merge before it.
			const branch = branchAt(call.dir);
			if (merged) continue;
			if (branch === NO_ANSWER) return refuseUnsure();
			if (NO_COMMITS.includes(branch)) return refuseCommit(branch);
		} else {
			followSwitch(call);
		}
	}
	return null;
}

let refused = null;
let judged = false; // by stage 1
try {
	refused = judgeText();
	judged = true;
	if (!refused) {
		startBudget();
		refused = judgeCommands();
	}
} catch (e) {
	// It cannot be read: the decision of stage 1 stands. Unless there is just too
	// much of it to say that it does no harm.
	if (isTooMuch(e))
		refused = refusal(`too much to check: ${command}`, TOO_MUCH_REASON);
	else if (!judged) throw e;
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
