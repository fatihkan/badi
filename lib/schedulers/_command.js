import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

// What the launchd, systemd and Task Scheduler adapters share: a registration
// that failed has to be an error, or the user believes a watcher is running
// that is not. `run` is spawnSync, or a stand-in in the tests.

/**
 * Run a scheduler tool. Null when it succeeds, else { message, status, output }:
 * the message quotes the tool, `output` is what it said.
 */
export function runTool(run, cmd, args) {
	const r = run(cmd, args, {
		encoding: "utf-8",
		// The answers that mean "not loaded" are recognised by their text.
		env: { ...process.env, LC_ALL: "C" },
	});
	if (!r.error && r.status === 0) return null;
	const output = String(r.stderr || r.stdout || "").trim();
	const why =
		r.error?.message ||
		`${r.signal ? `signal ${r.signal}` : `exit ${r.status}`}${output ? `: ${output}` : ""}`;
	const verb = args[0] === "--user" ? args[1] : args[0];
	return {
		message: `${cmd} ${verb} failed (${why})`,
		status: r.status,
		output,
	};
}

/** Run a scheduler tool; throws with its own message when it fails. */
export function runOrThrow(run, cmd, args) {
	const failure = runTool(run, cmd, args);
	if (failure) throw new Error(failure.message);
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
