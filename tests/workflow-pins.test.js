// Every action a workflow uses is pinned to a commit: a tag can be moved to
// other code. dist/github-actions is copied into the projects of users.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(ROOT, path), "utf-8");
const files = [
	".github/workflows",
	"dist/github-actions",
	"_bootstrap/badi-skills/.github/workflows",
].flatMap((dir) =>
	readdirSync(join(ROOT, dir))
		.filter((name) => /\.ya?ml$/.test(name))
		.map((name) => `${dir}/${name}`),
);

describe("workflows", () => {
	for (const file of files) {
		it(`${file}: actions are pinned and permissions are set`, () => {
			const text = read(file);
			const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)];
			assert.ok(uses.length > 0);
			for (const [, action, comment] of uses) {
				assert.match(action, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
				assert.match(comment, /#\s*\S/, `${action}: which version is it?`);
			}
			assert.match(text, /^permissions:/m);
		});
	}

	it("checkouts do not store the job token", () => {
		for (const file of [
			".github/workflows/dist-publish.yml",
			"dist/github-actions/security-review.yml",
			"_bootstrap/badi-skills/.github/workflows/validate.yml",
		]) {
			assert.match(
				read(file),
				/uses: actions\/checkout@.*\n\s+with:\n(?:\s+(?:#|ref:|fetch-depth:).*\n)*\s+persist-credentials: false\n/,
				file,
			);
		}
	});

	it("the review template says what pinning does not cover", () => {
		const text = read("dist/github-actions/security-review.yml");
		assert.doesNotMatch(text, /prompt-injection hardening/);
		assert.match(text, /without a fixed version/);
		assert.match(text, /Project settings in the pull request/);
	});

	it("make clean keeps the lockfile and make install uses it", () => {
		const makefile = read("Makefile");
		assert.doesNotMatch(makefile, /package-lock\.json/);
		assert.match(makefile, /^install:.*\n\tnpm ci$/m);
	});
});
