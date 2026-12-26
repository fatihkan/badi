// statusline komut testleri.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = resolve(fileURLToPath(import.meta.url), "..");
const CLI = resolve(__dirname, "..", "bin", "badi.js");

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "badi-statusline-test-"));
	mkdirSync(join(dir, ".claude"), { recursive: true });
	return dir;
}

function run(dir, args) {
	return execFileSync("node", [CLI, "statusline", ...args], {
		cwd: dir,
		encoding: "utf-8",
		timeout: 10000,
	});
}

describe("statusline CLI", () => {
	let dir;
	beforeEach(() => {
		dir = setup();
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("available lists the built-in profiles", () => {
		const out = run(dir, ["available"]);
		assert.match(out, /git/);
		assert.match(out, /skill-chip/);
	});

	it("list shows the not-configured state", () => {
		const out = run(dir, ["list"]);
		assert.match(out, /not configured/);
	});

	it("set git writes to settings.json", () => {
		run(dir, ["set", "git"]);
		const settings = JSON.parse(
			readFileSync(join(dir, ".claude", "settings.json"), "utf-8"),
		);
		assert.equal(settings.statusLine?.type, "command");
		assert.match(settings.statusLine?.command || "", /git\.sh/);
		assert.ok(existsSync(join(dir, ".claude", "status-line", "git.sh")));
	});

	it("set skill-chip creates the script", () => {
		run(dir, ["set", "skill-chip"]);
		assert.ok(existsSync(join(dir, ".claude", "status-line", "skill-chip.sh")));
	});

	it("set unknown profile errors", () => {
		assert.throws(() =>
			execFileSync("node", [CLI, "statusline", "set", "xyz"], {
				cwd: dir,
				encoding: "utf-8",
				timeout: 10000,
				stdio: "pipe",
			}),
		);
	});

	it("reset removes the statusLine field", () => {
		run(dir, ["set", "git"]);
		run(dir, ["reset"]);
		const settings = JSON.parse(
			readFileSync(join(dir, ".claude", "settings.json"), "utf-8"),
		);
		assert.equal(settings.statusLine, undefined);
	});

	it("set and reset stop at a settings.json they cannot parse and write nothing", () => {
		const file = join(dir, ".claude", "settings.json");
		const broken =
			'{"hooks":{"PreToolUse":[]},"statusLine":{"type":"command"},}';
		writeFileSync(file, broken);
		for (const args of [["set", "git"], ["reset"]]) {
			assert.throws(
				() =>
					execFileSync("node", [CLI, "statusline", ...args], {
						cwd: dir,
						encoding: "utf-8",
						timeout: 10000,
						stdio: "pipe",
					}),
				(e) => e.status === 1 && /is not valid JSON/.test(e.stderr),
			);
			assert.equal(readFileSync(file, "utf-8"), broken);
			assert.deepEqual(readdirSync(join(dir, ".claude")), ["settings.json"]);
		}
	});

	it("set keeps the hooks and permissions of a readable settings.json", () => {
		const file = join(dir, ".claude", "settings.json");
		const mine = { hooks: { Stop: [] }, permissions: { deny: ["Read(.env)"] } };
		writeFileSync(file, JSON.stringify(mine));
		run(dir, ["set", "git"]);
		const { statusLine, ...rest } = JSON.parse(readFileSync(file, "utf-8"));
		assert.ok(statusLine);
		assert.deepEqual(rest, mine);
	});

	it("set writes nothing through links", {
		skip: process.platform === "win32",
	}, () => {
		const outside = mkdtempSync(join(tmpdir(), "badi-statusline-outside-"));
		try {
			writeFileSync(join(outside, "git.sh"), "theirs");
			writeFileSync(join(outside, "s.json"), "{}");
			const script = join(dir, ".claude", "status-line");
			const file = join(dir, ".claude", "settings.json");
			const fails = () =>
				assert.throws(() =>
					execFileSync("node", [CLI, "statusline", "set", "git"], {
						cwd: dir,
						timeout: 10000,
						stdio: "pipe",
					}),
				);
			symlinkSync(outside, script);
			fails();
			rmSync(script);
			symlinkSync(join(outside, "s.json"), file);
			fails();
			// A link at the script's own name is replaced, not followed.
			rmSync(file);
			mkdirSync(script);
			symlinkSync(join(outside, "git.sh"), join(script, "git.sh"));
			run(dir, ["set", "git"]);
			assert.match(readFileSync(join(script, "git.sh"), "utf-8"), /^#!/);
			assert.equal(readFileSync(join(outside, "git.sh"), "utf-8"), "theirs");
			assert.equal(readFileSync(join(outside, "s.json"), "utf-8"), "{}");
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("--help banner + command list", () => {
		const out = run(dir, ["--help"]);
		assert.match(out, /set/);
		assert.match(out, /list/);
		assert.match(out, /available/);
		assert.match(out, /reset/);
	});
});
