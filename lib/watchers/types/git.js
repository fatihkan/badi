import { spawnSync } from "node:child_process";

const END_OF_OPTIONS = "--end-of-options";

function gitLog(args, cwd) {
	return spawnSync("git", ["log", "--pretty=%H %s", ...args], {
		cwd,
		encoding: "utf-8",
	});
}

/**
 * `git log <ref>..HEAD`, with the range marked as a revision.
 *
 * "--end-of-options" makes git read what follows as a revision and never as
 * an option. Git knows the word from 2.24 on; an older one stops with an
 * error that names it, and is then asked again without it. That is safe
 * because the caller has already turned away a ref that begins with "-".
 */
function gitLogSince(ref, cwd) {
	const range = `${ref}..HEAD`;
	const res = gitLog([END_OF_OPTIONS, range], cwd);
	if (res.status !== 0 && (res.stderr || "").includes(END_OF_OPTIONS)) {
		return gitLog([range], cwd);
	}
	return res;
}

/**
 * Git watcher: polls `git log` within a scope and matches a regex pattern.
 *
 * Accepted check shape:
 *   { type: "git", pattern: "merge conflict|fatal", scope: "last-10-commits" }
 *
 * Scopes:
 *   "last-N-commits"  (N integer; default N=10)
 *   "since:<gitref>"  (e.g. "since:HEAD~5" or a tag/branch; a ref that begins
 *                     with "-" is refused)
 *   "all"
 */
export default function runGitCheck(check, { cwd }) {
	if (!check.pattern) {
		return { pass: false, message: "git watch pattern empty" };
	}
	const scope = check.scope || "last-10-commits";
	let res;
	const m = scope.match(/^last-(\d+)-commits?$/);
	if (m) {
		res = gitLog([`-${m[1]}`], cwd);
	} else if (scope.startsWith("since:")) {
		const ref = scope.slice("since:".length);
		// The ref comes from the watcher file. One that begins with "-" would be
		// an option to git (--output=<file> writes a file), so git never sees it.
		if (ref.startsWith("-")) {
			return {
				pass: false,
				message: 'Refused: the ref of a "since:" scope cannot begin with "-"',
			};
		}
		res = gitLogSince(ref, cwd);
	} else if (scope === "all") {
		res = gitLog([], cwd);
	} else {
		return { pass: false, message: `Unknown git scope: ${scope}` };
	}

	if (res.status !== 0) {
		return {
			pass: false,
			message: "git log failed",
			details: [(res.stderr || "").trim()],
		};
	}
	const re = new RegExp(check.pattern, "i");
	const matches = (res.stdout || "").split("\n").filter((l) => l && re.test(l));
	if (matches.length === 0) {
		return { pass: true, message: `OK (${scope})` };
	}
	return {
		pass: false,
		message: `${matches.length} commit matches (/${check.pattern}/)`,
		details: matches.slice(0, 10),
	};
}
