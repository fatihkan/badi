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

	it("api-test masks a repeated value that is JSON-escaped or percent-encoded", async () => {
		const value = ["Bearer", 'made"up\\word/with+signs=='].join(" ");
		const server = createServer((req, res) => {
			const said = req.headers["x-made-up"];
			const word = said.split(" ")[1];
			res.setHeader("X-Echo", encodeURIComponent(said));
			const answer = { said, word, encoded: encodeURIComponent(word) };
			// The second is no JSON as a whole, so it is printed as it came.
			res.end((req.url === "/text" ? "data: " : "") + JSON.stringify(answer));
		});
		await new Promise((done) => server.listen(0, "127.0.0.1", done));
		try {
			for (const path of ["json", "text"]) {
				const { stdout } = await promisify(execFile)(
					process.execPath,
					[
						...[BIN, "dev", "api-test"],
						`http://127.0.0.1:${server.address().port}/${path}`,
						...["--header", `X-Made-Up: ${value}`],
					],
					{ encoding: "utf-8", timeout: 15000 },
				);
				assert.match(stdout, /x-echo +\[hidden\]\n/);
				for (const key of ["said", "word", "encoded"])
					assert.match(stdout, new RegExp(`"${key}": ?"\\[hidden\\]"`));
				assert.doesNotMatch(stdout, /made|signs/);
			}
		} finally {
			server.close();
		}
	});

	describe("api-test with a password in the URL", () => {
		// Put together here, so that no part of this file reads as a credential.
		const password = ["made", "up", "word"].join("-");
		const withLogin = (rest, user = "someone") =>
			["http://", user, ":", password, "@", rest].join("");

		// Node's fetch refuses a URL with credentials, so no answer ever comes.
		// This stand-in sends them the way a browser does, and shows what is
		// printed if a request with such a URL is answered.
		const SENDING_FETCH = `data:text/javascript,${encodeURIComponent(`
			const real = globalThis.fetch;
			globalThis.fetch = (typed, opts) => {
				const url = new URL(typed);
				const login = [url.username, url.password].join(":");
				url.username = url.password = "";
				const authorization = "Basic " + Buffer.from(login).toString("base64");
				return real(url, { ...opts, headers: { ...opts.headers, authorization } });
			};`)}`;

		async function apiTest(url, nodeArgs = []) {
			const args = [...nodeArgs, BIN, "dev", "api-test", url];
			const opts = { encoding: "utf-8", timeout: 15000 };
			const r = await promisify(execFile)(process.execPath, args, opts).then(
				(done) => ({ ...done, code: 0 }),
				(e) => e,
			);
			return { code: r.code, out: r.stdout + r.stderr };
		}

		async function withServer(answer, use) {
			const seen = [];
			const server = createServer((req, res) => {
				seen.push(req);
				answer(req, res);
			});
			await new Promise((done) => server.listen(0, "127.0.0.1", done));
			try {
				await use(`127.0.0.1:${server.address().port}`, seen);
			} finally {
				server.close();
			}
		}

		it("a request that fails: refused by fetch, no server, no valid URL", async () => {
			await withServer(
				(_req, res) => res.end("ok"),
				async (host, seen) => {
					const { code, out } = await apiTest(withLogin(`${host}/a`));
					assert.equal(code, 1, out);
					assert.ok(out.includes(`API Test: GET http://[hidden]@${host}/a`));
					assert.match(out, /Error: .*http:\/\/\[hidden\]@127/);
					assert.ok(!out.includes(password), out);
					assert.equal(seen.length, 0);
				},
			);
			for (const [url, nodeArgs] of [
				[withLogin("127.0.0.1:9/"), ["--import", SENDING_FETCH]],
				[withLogin("127.0.0.1:port/"), []],
				[withLogin("127.0.0.1/").replace("made-", "made/"), []],
				[withLogin("127.0.0.1/").replace("//", ""), []],
			]) {
				const { code, out } = await apiTest(url, nodeArgs);
				assert.equal(code, 1, out);
				assert.match(out, /API Test: GET http:(?:\/\/)?\[hidden\]@127/);
				assert.doesNotMatch(out, /up-word|someone/);
			}
		});

		it("a request that succeeds, with an answer that repeats the password", async () => {
			await withServer(
				(req, res) => {
					const sent = req.headers.authorization.split(" ")[1];
					const login = Buffer.from(sent, "base64").toString();
					res.statusCode = 201;
					res.setHeader("Location", withLogin(req.headers.host, "other"));
					res.setHeader("X-Echo", login);
					res.end(req.url === "/json" ? JSON.stringify({ login }) : login);
				},
				async (host, seen) => {
					for (const path of ["text", "json"]) {
						const { code, out } = await apiTest(withLogin(`${host}/${path}`), [
							"--import",
							SENDING_FETCH,
						]);
						assert.equal(code, 0, out);
						assert.ok(out.includes(`GET http://[hidden]@${host}/${path}`), out);
						assert.match(out, /x-echo +someone:\[hidden\]/);
						assert.match(out, /Body:\n[\s\S]*someone:\[hidden\]/);
						assert.match(out, /location +http:\/\/\[hidden\]@127/);
						assert.ok(!out.includes(password), out);
					}
					assert.equal(seen.length, 2);
				},
			);
		});

		it("a password with a quote and a backslash, repeated in JSON", async () => {
			await withServer(
				(req, res) => {
					const sent = req.headers.authorization.split(" ")[1];
					const login = decodeURIComponent(Buffer.from(sent, "base64"));
					res.end(JSON.stringify({ login, again: encodeURIComponent(login) }));
				},
				async (host) => {
					const typed = encodeURIComponent('made"up\\word');
					const url = ["http://someone:", typed, "@", host, "/"].join("");
					const { code, out } = await apiTest(url, ["--import", SENDING_FETCH]);
					assert.equal(code, 0, out);
					assert.match(out, /"login": "someone:\[hidden\]"/);
					assert.match(out, /"again": "someone%3A\[hidden\]"/);
					assert.doesNotMatch(out, /made|word/);
				},
			);
		});

		it("an @ in the path or the query is not taken for a login", async () => {
			await withServer(
				(_req, res) => res.end("ok"),
				async (host, seen) => {
					const { code, out } = await apiTest(`http://${host}/@me?to=a@b`);
					assert.equal(code, 0, out);
					assert.ok(out.includes(`GET http://${host}/@me?to=a@b`), out);
					assert.equal(seen[0].url, "/@me?to=a@b");
				},
			);
		});
	});

	it("hideValues hides a value, its words, and the longer one first", () => {
		const hide = (text) => hideValues(text, ["Bearer abcdefgh", "abcdefghij"]);
		assert.equal(hide("x Bearer abcdefgh y"), "x [hidden] y");
		assert.equal(hide("only abcdefgh."), "only [hidden].");
		assert.equal(hide("abcdefghij"), "[hidden]");
		assert.equal(hide("the Bearer scheme"), "the Bearer scheme");
		assert.equal(hideValues("127.0.0.1", ["1", ""]), "127.0.0.1");
		// Half of a surrogate pair cannot be percent-encoded.
		assert.equal(hideValues("a \ud800bcd", ["\ud800bcd"]), "a [hidden]");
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
