import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { hideValues } from "../lib/helpers.js";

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

	it("api-test refuses a header value with a line break, without showing it", () => {
		const r = spawnSync(
			process.execPath,
			[
				...[BIN, "dev", "api-test", "http://127.0.0.1:9/"],
				...["--header", "Authorization: Bearer A-VALUE\nB-VALUE"],
			],
			{ encoding: "utf-8", timeout: 15000 },
		);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /value of the header "Authorization" contains/);
		assert.doesNotMatch(r.stdout + r.stderr, /A-VALUE|B-VALUE/);
	});

	it("api-test escapes the answer and masks a value the server repeats", async () => {
		const server = createServer((req, res) => {
			res.statusCode = 401;
			res.setHeader("X-Echo", `got ${req.headers.authorization} \u009b31m`);
			const said = `no: ${req.headers.authorization}\n\tnext\u001b[31m\u202e`;
			res.end(req.url === "/json" ? JSON.stringify({ said }) : said);
		});
		await new Promise((done) => server.listen(0, "127.0.0.1", done));
		try {
			for (const path of ["text", "json"]) {
				const { stdout } = await promisify(execFile)(
					process.execPath,
					[
						...[BIN, "dev", "api-test"],
						`http://127.0.0.1:${server.address().port}/${path}`,
						...["--header", "Authorization: Bearer SECRET-VALUE"],
					],
					{ encoding: "utf-8", timeout: 15000 },
				);
				assert.doesNotMatch(stdout, /SECRET-VALUE/);
				assert.match(stdout, /no: \[hidden\]/);
				assert.match(stdout, /x-echo +got \[hidden\] .*\\u009b31m/);
				// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
				assert.doesNotMatch(stdout, /[\u001b\u009b\u202e]/);
				assert.match(stdout, /\\u001b\[31m\\u202e/);
				if (path === "text") assert.match(stdout, /\n\tnext/);
			}
		} finally {
			server.close();
		}
	});

	it("hideValues hides a value, its words, and the longer one first", () => {
		const hide = (text) => hideValues(text, ["Bearer abcdefgh", "abcdefghij"]);
		assert.equal(hide("x Bearer abcdefgh y"), "x [hidden] y");
		assert.equal(hide("only abcdefgh."), "only [hidden].");
		assert.equal(hide("abcdefghij"), "[hidden]");
		assert.equal(hide("the Bearer scheme"), "the Bearer scheme");
		assert.equal(hideValues("127.0.0.1", ["1", ""]), "127.0.0.1");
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
