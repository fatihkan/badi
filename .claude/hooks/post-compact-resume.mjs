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

// Badi - Post-Compaction Resume (SessionStart - Resumed)
// Restores context after compaction.

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	projectRoot,
	readRegularFile,
	removeLinkFree,
	writeContextInjection,
} from "./_util.mjs";

const root = projectRoot();
const marker = join(root, ".claude", ".compaction-occurred");

if (!existsSync(marker)) {
	process.exit(0);
}

// The marker is a file of the project, so what it says is not ours until it has
// the form pre-compact-handoff writes: no other text gets into the session.
const TIME_STAMP = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
const said = readRegularFile(marker, 64)?.toString("utf-8").trim() ?? "";
const compactTime = TIME_STAMP.test(said) ? said : "unknown";

// Reset session counters. Only regular files reached through real
// directories are removed: with .claude/hooks a link, the files of that name
// in the directory it points to are not this project's to delete.
for (const f of [
	join(root, ".claude", "hooks", "__counter"),
	join(root, ".claude", "hooks", "quality-gate-active"),
	marker,
]) {
	removeLinkFree(f);
}

// v1.31.0 fix: Anthropic 2.1.139 hook terminal-isolation compliance.
// Old plain-text stdout never reached SessionStart context; injected via the
// additionalContext JSON protocol.
writeContextInjection(
	`[badi:post-compact-resume] Resuming after compaction (${compactTime}).\n\n` +
		"To reload context:\n" +
		"1. Read .claude/memory.md\n" +
		"2. Read the latest daily note\n" +
		"3. Continue working on the in-progress task\n\n" +
		"Priority: finish the half-done work.",
	"SessionStart",
);
process.exit(0);
