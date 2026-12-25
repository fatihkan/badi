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

// Badi - Stop Verdict Log (Stop Hook - Async)
// Records end-of-session decisions and learnings.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	appendLog,
	logPath,
	projectRoot,
	readStdinJson,
	shorten,
	timestamp,
	writeLinkFree,
} from "./_util.mjs";

const input = await readStdinJson();
const ts = timestamp();
const root = projectRoot();
const counterFile = join(root, ".claude", "hooks", "__counter");
const qualityGateFile = join(root, ".claude", "hooks", "quality-gate-active");

let blockCount = 0;
if (existsSync(counterFile)) {
	try {
		blockCount =
			Number.parseInt(readFileSync(counterFile, "utf-8").trim(), 10) || 0;
	} catch {
		/* no-op */
	}
}

const decision = input.decision || "unknown";
const reason = input.reason || "";
const learning = input.learning || "";

appendLog(
	logPath("verdicts.jsonl"),
	JSON.stringify({ timestamp: ts, decision, reason, learning }),
);

// The counter, the gate marker and the nominations file are written with
// writeLinkFree(): it creates .claude/hooks when missing and writes nothing
// where .claude, .claude/hooks or the file itself is a link, so a project
// cannot aim these writes at a file of its choosing.
if (decision === "block") {
	blockCount += 1;
	writeLinkFree(counterFile, String(blockCount));
	appendLog(
		logPath("incident-log.md"),
		`- \`${ts}\` | STOP-VERDICT | BLOCK | ${shorten(reason, 150)}`,
	);
}

if (blockCount >= 2) {
	writeLinkFree(qualityGateFile, "");
	appendLog(
		logPath("incident-log.md"),
		`- \`${ts}\` | QUALITY-GATE | WARN | Quality gate activated (${blockCount} blocks)`,
	);
}

if (learning && learning !== "null") {
	writeLinkFree(
		join(root, ".claude", "knowledge-nominations.md"),
		`\n- \`${ts}\` | ${learning}\n`,
		{ append: true },
	);
}

process.exit(0);
