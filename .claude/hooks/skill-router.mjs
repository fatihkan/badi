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

// Badi - UserPromptSubmit Auto-Router
//
// Injects from two vaults:
//   skills-vault   → full SKILL.md body (high information density)
//   commands-vault → command name + 1-line hint (v1.26+)
//
// To enable:  badi skills auto on
// To disable: badi skills auto off

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	commandAvailable,
	projectRoot,
	readStdinJson,
	writeContextInjection,
} from "./_util.mjs";

const input = await readStdinJson();
const prompt = input.prompt || "";

if (!prompt.trim()) process.exit(0);

const wordCount = prompt.trim().split(/\s+/).length;
if (wordCount < 3) process.exit(0);

// What all children may take together: the hook is registered with 30 s. A child
// that ignores the signal of its timeout would be waited for, so it is SIGKILL.
const until = Date.now() + 12_000;
const limit = () => ({
	timeout: Math.max(1, Math.min(4000, until - Date.now())),
	killSignal: "SIGKILL",
});

const root = projectRoot();
const skillsVault = join(root, ".claude", "skills-vault");
const commandsVault = join(root, ".claude", "commands-vault");
const hasSkills = existsSync(skillsVault);
const hasCommands = existsSync(commandsVault);
if (!hasSkills && !hasCommands) process.exit(0);

/** What `git ls-files` answers in the project root: exit code and output. */
function lsFiles(...args) {
	const r = spawnSync("git", ["ls-files", ...args], {
		cwd: root,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
		...limit(),
	});
	return { code: r.status, out: r.stdout ?? "" };
}

/**
 * True only for a file that exists and that git says it does not track: one
 * the user installed here. A tracked one came with the repository, and running
 * it would run the repository's code because a prompt was typed.
 */
function isLocalInstall(name) {
	const path = `node_modules/.bin/${name}`;
	if (!existsSync(join(root, path))) return false;
	// 1 means "not tracked"; anything else (no repository, no git) is no answer.
	if (lsFiles("--error-unmatch", "--", path).code !== 1) return false;
	// Git also says so for a file behind a tracked link or in a submodule, and
	// for one tracked in other letter case, which is the same file on most macOS
	// and Windows disks. So no step of the path may be an entry of its own.
	const steps = ["node_modules", "node_modules/.bin", path];
	const { code, out } = lsFiles(
		"-z",
		"--",
		...steps.map((s) => `:(icase)${s}`),
	);
	return (
		code === 0 &&
		!out.split("\0").some((entry) => steps.includes(entry.toLowerCase()))
	);
}

// find the badi binary (npm-link, npm-global, node_modules fallback)
let badi;
if (commandAvailable("badi")) {
	badi = "badi";
} else {
	const local = ["badi", "badi.cmd"].find(isLocalInstall); // .cmd: Windows
	if (!local) process.exit(0);
	badi = join(root, "node_modules", ".bin", local);
}

function tryCall(args) {
	try {
		return execFileSync(badi, args, {
			encoding: "utf-8",
			cwd: root,
			stdio: ["ignore", "pipe", "ignore"],
			...limit(),
		}).trim();
	} catch {
		return "";
	}
}

const parts = [];
if (hasSkills) {
	const out = tryCall(["skills", "route", "--inject", "--top", "3", prompt]);
	if (out) parts.push(out);
}
if (hasCommands) {
	const out = tryCall(["commands", "route", "--inject", "--top", "3", prompt]);
	if (out) parts.push(out);
}

const injection = parts.join("\n\n");
if (!injection) process.exit(0);

writeContextInjection(injection);
process.exit(0);
