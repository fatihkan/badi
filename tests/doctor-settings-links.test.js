// `badi doctor` says of a linked settings file that badi does not read through
// it. Nothing behind the link may then be judged, printed or change the result.

import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import claude from "../lib/harnesses/claude.js";
import qwen from "../lib/harnesses/qwen.js";

const SRC = join(import.meta.dirname, "..", ".claude");
const LINK = "is a symbolic link; badi does not read or write through it";

let box;
let project;
beforeEach(() => {
	box = mkdtempSync(join(tmpdir(), "badi-settings-links-"));
	project = join(box, "project");
	mkdirSync(project);
});
afterEach(() => rmSync(box, { recursive: true, force: true }));

/** Put a link at `rel` to a file outside the project with this content. */
function link(rel, content) {
	const outside = join(box, "outside.json");
	writeFileSync(
		outside,
		typeof content === "string" ? content : JSON.stringify(content),
	);
	rmSync(join(project, rel), { force: true });
	symlinkSync(outside, join(project, rel));
}

const byLabel = (report, label) => {
	const found = report.checks.find((c) => label.test(c.label));
	assert.ok(found, `${label}: ${JSON.stringify(report.checks, null, 1)}`);
	return found;
};

function assertNotKnown(report, rel, labels) {
	for (const label of labels) {
		const check = byLabel(report, label);
		assert.equal(check.status, "warn", check.label);
		assert.deepEqual(check.detail, [`not known: ${rel} ${LINK}`], check.label);
	}
}

const hook = (matcher, command) => ({
	matcher,
	hooks: [{ type: "command", command, timeout: 30 }],
});
const FOREIGN = {
	disableAllHooks: true,
	hooks: {
		PreToolUse: [hook("NoSuchTool", "node .claude/hooks/from-outside.mjs")],
		SessionStart: [hook("new", "node .claude/hooks/from-outside.mjs")],
	},
};

describe("doctor on a settings file that is a link", {
	skip: process.platform === "win32",
}, () => {
	it("claude: settings.json", () => {
		claude.install({ target: project, src: SRC });
		link(".claude/settings.json", FOREIGN);
		const report = claude.doctor({ target: project, src: SRC });
		assert.doesNotMatch(
			JSON.stringify(report),
			/from-outside|NoSuchTool|disableAllHooks: no hook runs/,
		);
		assertNotKnown(report, ".claude/settings.json", [
			/^hook matchers name live tools/,
			/^Hooks named in settings\.json exist/,
			/^SessionStart matchers/,
			/^hook commands are project-root anchored/,
			/^hooks are not switched off/,
		]);

		// The report is the same whatever is behind the link.
		link(
			".claude/settings.json",
			readFileSync(join(SRC, "settings.json"), "utf-8"),
		);
		assert.deepEqual(claude.doctor({ target: project, src: SRC }), report);
	});

	it("claude: settings.local.json", () => {
		claude.install({ target: project, src: SRC });
		link(".claude/settings.local.json", FOREIGN);
		const report = claude.doctor({ target: project, src: SRC });
		assert.doesNotMatch(JSON.stringify(report), /from-outside|NoSuchTool/);
		assertNotKnown(report, ".claude/settings.local.json", [
			/^SessionStart matchers/,
			/^hooks are not switched off/,
		]);
		link(".claude/settings.local.json", "{}");
		assert.deepEqual(claude.doctor({ target: project, src: SRC }), report);
	});

	it("qwen: settings.json, which cannot make doctor fail either", () => {
		qwen.install({ target: project, src: SRC });
		link(".qwen/settings.json", {
			...FOREIGN,
			hooks: { PreToolUse: [hook("Bash", "node .claude/hooks/x.mjs")] },
		});
		const report = qwen.doctor({ target: project, src: SRC });
		assert.equal(report.fail, 0, JSON.stringify(report.checks, null, 1));
		assertNotKnown(report, ".qwen/settings.json", [
			/^hook matchers use Qwen tool ids/,
			/^hook commands are project-root anchored/,
			/^hooks are not switched off/,
			/^no key appears twice/,
		]);
		link(".qwen/settings.json", "{}");
		assert.deepEqual(qwen.doctor({ target: project, src: SRC }), report);
	});

	it("a regular file is still judged", () => {
		claude.install({ target: project, src: SRC });
		qwen.install({ target: project, src: SRC });
		writeFileSync(
			join(project, ".claude", "settings.json"),
			JSON.stringify(FOREIGN),
		);
		writeFileSync(
			join(project, ".qwen", "settings.json"),
			JSON.stringify({ hooks: { PreToolUse: [hook("Bash", "x")] } }),
		);
		const report = claude.doctor({ target: project, src: SRC });
		assert.equal(byLabel(report, /^Hook: from-outside/).status, "fail");
		assert.equal(byLabel(report, /^hook matchers name live/).status, "warn");
		const other = qwen.doctor({ target: project, src: SRC });
		assert.equal(byLabel(other, /^hook matchers use Qwen/).status, "fail");
	});
});
