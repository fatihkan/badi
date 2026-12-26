import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

const BIN = join(import.meta.dirname, "..", "bin", "badi.js");
const run = (...args) =>
	execFileSync("node", [BIN, ...args], {
		encoding: "utf-8",
		timeout: 15000,
	}).trim();

describe("badi dev", () => {
	it("shows help", () => {
		const out = run("dev");
		assert.ok(out.includes("DevOps"));
		assert.ok(out.includes("badi dev deps"));
		assert.ok(out.includes("badi dev bundle"));
	});

	it("bundle runs", () => {
		const out = run("dev", "bundle");
		assert.ok(out.includes("Bundle") || out.includes("Framework"));
	});

	it("api-test shows help", () => {
		const out = run("dev", "api-test");
		assert.ok(out.includes("API") || out.includes("Usage"));
	});

	it("api-test sends the headers but does not print their values", async () => {
		let received;
		const server = createServer((req, res) => {
			received = req.headers;
			res.setHeader("Set-Cookie", "sid=RESPONSE-VALUE");
			res.end("ok");
		});
		await new Promise((done) => server.listen(0, "127.0.0.1", done));
		try {
			const args = ["Authorization: Bearer A-VALUE", "X-Custom: B-VALUE"];
			const { stdout } = await promisify(execFile)(
				process.execPath,
				[
					BIN,
					"dev",
					"api-test",
					`http://127.0.0.1:${server.address().port}/`,
					...[...args, "Accept: text/plain"].flatMap((h) => ["--header", h]),
				],
				{ encoding: "utf-8", timeout: 15000 },
			);
			assert.equal(received.authorization, "Bearer A-VALUE");
			assert.equal(received["x-custom"], "B-VALUE");
			assert.doesNotMatch(stdout, /A-VALUE|B-VALUE|RESPONSE-VALUE/);
			assert.match(stdout, /Authorization: \[hidden\]/);
			assert.match(stdout, /Accept: text\/plain/);
		} finally {
			server.close();
		}
	});

	it("unknown command throws an error", () => {
		assert.throws(() => run("dev", "invalid"), { status: 1 });
	});

	it("docker-lint throws an error when Dockerfile is missing", () => {
		if (!existsSync("Dockerfile")) {
			assert.throws(() => run("dev", "docker-lint"), { status: 1 });
		}
	});
});
