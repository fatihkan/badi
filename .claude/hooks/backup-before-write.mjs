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

// Badi - Backup Before Write (PreToolUse - Async)
// Automatically creates a backup before file changes.

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
	ignoreRuntimeDir,
	olderThan,
	projectRoot,
	readStdinJson,
} from "./_util.mjs";

const input = await readStdinJson();
const filePath = input.tool_input?.file_path || input.tool_input?.path || "";

if (!filePath || !existsSync(filePath)) {
	process.exit(0);
}

// Paths to skip
const skipPatterns = [
	".claude/backups",
	".test-tmp-",
	"/tmp/",
	".claude\\backups",
	".claude/logs/",
	".claude\\logs\\",
];
if (skipPatterns.some((p) => filePath.includes(p))) {
	process.exit(0);
}

// Never copy credential files. A backup is a second plaintext copy that
// outlives the edit, and the ignore rules written for the original (git,
// Docker, sync tools) do not cover a differently named .bak.
const SECRET_FILE =
	/^(\.env(\..+)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519))$|\.(pem|key|p12|pfx)$/i;
if (SECRET_FILE.test(basename(filePath))) {
	process.exit(0);
}

const root = projectRoot();
const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
ignoreRuntimeDir(join(root, ".claude", "backups"));
const backupDir = join(root, ".claude", "backups", today);
mkdirSync(backupDir, { recursive: true });

const d = new Date();
const pad = (n) => String(n).padStart(2, "0");
const stamp = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

const dest = join(backupDir, `${basename(filePath)}.${stamp}.bak`);
try {
	copyFileSync(filePath, dest);
} catch {
	/* no-op */
}

// Clean up backup dirs older than 7 days
const backupsRoot = join(root, ".claude", "backups");
if (existsSync(backupsRoot)) {
	for (const entry of readdirSync(backupsRoot)) {
		const p = join(backupsRoot, entry);
		try {
			if (statSync(p).isDirectory() && olderThan(p, 7)) {
				rmSync(p, { recursive: true, force: true });
			}
		} catch {
			/* no-op */
		}
	}
}

process.exit(0);
