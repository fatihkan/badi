import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

// What the launchd, systemd and Task Scheduler adapters share: a registration
// that failed has to be an error, or the user believes a watcher is running
// that is not. `run` is spawnSync, or a stand-in in the tests.

/** Run a scheduler tool; throws with its own message when it fails. */
export function runOrThrow(run, cmd, args) {
	const r = run(cmd, args, { encoding: "utf-8" });
	if (!r.error && r.status === 0) return;
	const output = String(r.stderr || r.stdout || "").trim();
	const why =
		r.error?.message ||
		`${r.signal ? `signal ${r.signal}` : `exit ${r.status}`}${output ? `: ${output}` : ""}`;
	throw new Error(
		`${cmd} ${args[0] === "--user" ? args[1] : args[0]} failed (${why})`,
	);
}

/**
 * Remember what `paths` hold now; the returned function puts it back. A job
 * file left behind by a failed registration would be picked up at next login.
 */
export function snapshotFiles(paths) {
	const before = paths.map((p) => [p, existsSync(p) ? readFileSync(p) : null]);
	return () => {
		for (const [p, bytes] of before) {
			if (bytes) writeFileSync(p, bytes);
			else if (existsSync(p)) unlinkSync(p);
		}
	};
}
