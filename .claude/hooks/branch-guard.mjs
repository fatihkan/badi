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
// only refuse more.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	analyzeCommand,
	appendLog,
	branchOf,
	effectiveBranchForCommit,
	gitCall,
	incidentLine,
	isGitCommit,
	isProtectedBranch,
	logPath,
	pushPlan,
	readStdinJson,
	resolveTargetDir,
	stripHeredocs,
	switchTarget,
	UNKNOWN,
	writeDecision,
} from "./_util.mjs";

const input = await readStdinJson();
const command = input.tool_input?.command || "";
if (!command) process.exit(0);

const baseDir = input.cwd || process.cwd();
const NO_COMMITS = ["main", "master", "production"];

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

// ─── Stage 1: the raw text and the branch that is checked out ───

function judgeText() {
	// Evaluate the repo the command actually targets (cd/git -C), not just the
	// hook's own cwd — and ignore heredoc bodies when scanning for operations.
	const baseBranch = branchOf(resolveTargetDir(command, baseDir));
	const scan = stripHeredocs(command);

	// Force push: block on main/master/release/* branches
	// --force | --force-with-lease | -f flag (finding #8).
	if (/git\s+push.*(--force\b|\s-f\b)/.test(scan)) {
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
	if (!isGitCommit(scan)) return null;

	// Do not block merge commits — git merge already creates a commit automatically
	if (/git\s+merge\b/.test(scan)) return null;

	// The branch the commit would actually land on: a `git switch -c`/`checkout -b`
	// earlier in the same compound command takes effect before the commit.
	const branch = effectiveBranchForCommit(command, baseBranch);
	return NO_COMMITS.includes(branch) ? refuseCommit(branch) : null;
}

// ─── Stage 2: what each git command in it does ───

function git(dir, ...args) {
	try {
		return execFileSync("git", args, {
			cwd: dir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return "";
	}
}

// The branch of each repository as of the command being looked at: a
// `git switch -c` earlier in the same command line has taken effect by then.
const branches = new Map();
const keyOf = (dir) => git(dir, "rev-parse", "--show-toplevel") || dir;

function branchAt(dir) {
	const key = keyOf(dir);
	if (!branches.has(key)) branches.set(key, branchOf(dir));
	return branches.get(key);
}

function followSwitch(call) {
	const target = switchTarget(call);
	if (!target || target.name === "HEAD" || target.name === "@") return;
	const { dir } = call;
	let { name } = target;
	if (name === "-") name = git(dir, "rev-parse", "--abbrev-ref", "@{-1}");
	// `git checkout README.md` restores a file and stays on the branch.
	const restores =
		call.sub === "checkout" &&
		!target.created &&
		existsSync(resolve(dir, name)) &&
		!git(dir, "for-each-ref", `refs/heads/${name}`, `refs/remotes/*/${name}`);
	if (!restores) branches.set(keyOf(dir), name.replace(/^refs\/heads\//, ""));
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
	for (const cmd of analyzeCommand(command, baseDir)) {
		const call = gitCall(cmd);
		if (!call) continue;
		if (call.sub === "push") {
			const refused = judgePush(call);
			if (refused) return refused;
		} else if (call.sub === "merge") {
			merged ||= !/^--(abort|quit)$/.test(call.texts[0] ?? "");
		} else if (call.sub === "commit") {
			// Do not block merge commits: this one concludes the merge before it.
			const branch = branchAt(call.dir);
			if (!merged && NO_COMMITS.includes(branch)) return refuseCommit(branch);
		} else {
			followSwitch(call);
		}
	}
	return null;
}

let refused = judgeText();
if (!refused) {
	try {
		refused = judgeCommands();
	} catch {
		// It cannot be read: the decision of stage 1 stands.
	}
}
if (refused) {
	appendLog(
		logPath("incident-log.md"),
		incidentLine("BRANCH-GUARD", "BLOCK", refused.entry),
	);
	writeDecision("block", refused.reason);
}

process.exit(0);
