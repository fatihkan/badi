// An error message can quote a path, an argument or file content, so the event
// log keeps the kind of an error and never its text.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const saved = ["HOME", "USERPROFILE", "BADI_TELEMETRY"].map((key) => [
	key,
	process.env[key],
]);
const home = mkdtempSync(join(tmpdir(), "badi-events-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
delete process.env.BADI_TELEMETRY; // read when the module is loaded
const { emit, errorLabel, getEventsPath, timeCommand } = await import(
	"../lib/observability/event-emitter.js"
);

after(() => {
	for (const [key, value] of saved) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(home, { recursive: true, force: true });
});

it("a failed command leaves the error's code or name, not its message", async () => {
	const enoent = Object.assign(new Error("open /private-marker"), {
		code: "ENOENT",
	});
	for (const error of [enoent, new TypeError("bad private-marker")]) {
		await assert.rejects(
			timeCommand("demo", [], () => {
				throw error;
			}),
		);
	}
	// A caller that still passes the message does not get it stored either.
	emit("badi.command.failed", { cmd: "demo", error_message: "private-marker" });

	const log = getEventsPath();
	assert.ok(log.startsWith(home));
	assert.ok(existsSync(log));
	const text = readFileSync(log, "utf-8");
	assert.doesNotMatch(text, /private-marker|error_message/);
	const labels = text
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line).error)
		.filter(Boolean);
	assert.deepEqual(labels, ["ENOENT", "TypeError"]);
});

it("errorLabel never returns free text", () => {
	assert.equal(errorLabel("some text"), "Error");
	assert.equal(errorLabel(undefined), "Error");
	assert.equal(errorLabel({ code: "a b", name: "c/d" }), "Error");
	assert.equal(errorLabel({ code: 5 }), "Error");
});
