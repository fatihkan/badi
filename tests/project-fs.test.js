// lib/project-fs.js: reads, writes and deletes in a project whose content is
// untrusted. No path component below the root may be a symbolic link, and
// nothing is changed through a link at the target's own name.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import {
	appendProjectFile,
	copyIntoProject,
	copyWithinProject,
	listProjectDir,
	ProjectFsError,
	printable,
	projectDir,
	projectEntry,
	readProjectBytes,
	readProjectText,
	removeProjectFile,
	removeProjectTree,
	toProjectRel,
	writeProjectFile,
} from "../lib/project-fs.js";

const POSIX = process.platform !== "win32";
const LINKS = { skip: !POSIX && "symbolic links need a privilege on Windows" };

const sandboxes = [];
let root;
let outside;
let secret;

beforeEach(() => {
	const box = mkdtempSync(join(tmpdir(), "badi-project-fs-"));
	sandboxes.push(box);
	root = join(box, "project");
	outside = join(box, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	secret = join(outside, "secret.txt");
	writeFileSync(secret, "theirs");
});
after(() => {
	for (const box of sandboxes) rmSync(box, { recursive: true, force: true });
});

const inRoot = (...parts) => join(root, ...parts);
const text = (...parts) => readFileSync(inRoot(...parts), "utf-8");
const mode = (path) => statSync(path).mode & 0o777;
const fails = (code, path) => (e) => {
	assert.ok(e instanceof ProjectFsError, `not a ProjectFsError: ${e.stack}`);
	assert.equal(e.code, code, e.message);
	if (path !== undefined) {
		assert.equal(e.path, path);
		assert.ok(e.message.startsWith(path), e.message);
	}
	return true;
};
function outsideUntouched() {
	assert.deepEqual(readdirSync(outside), ["secret.txt"]);
	assert.equal(readFileSync(secret, "utf-8"), "theirs");
}

// Every function that takes a path, called with one it should accept or not.
const CALLS = {
	projectDir: (rel) => projectDir(root, rel),
	"projectDir create": (rel) => projectDir(root, rel, { create: true }),
	projectEntry: (rel) => projectEntry(root, rel),
	writeProjectFile: (rel) => writeProjectFile(root, rel, "x"),
	"writeProjectFile refuse": (rel) =>
		writeProjectFile(root, rel, "x", { ifExists: "refuse" }),
	appendProjectFile: (rel) => appendProjectFile(root, rel, "x"),
	copyIntoProject: (rel) => copyIntoProject(root, rel, secret),
	"copyWithinProject from": (rel) => copyWithinProject(root, rel, "copy"),
	"copyWithinProject to": (rel) => copyWithinProject(root, "own.txt", rel),
	removeProjectFile: (rel) => removeProjectFile(root, rel),
	removeProjectTree: (rel) => removeProjectTree(root, rel),
	readProjectText: (rel) => readProjectText(root, rel),
	readProjectBytes: (rel) => readProjectBytes(root, rel),
	listProjectDir: (rel) => listProjectDir(root, rel),
};

describe("project-fs: every function", () => {
	for (const [name, call] of Object.entries(CALLS)) {
		it(`${name} rejects paths that are not plainly below the root`, () => {
			writeFileSync(inRoot("own.txt"), "mine");
			const before = readdirSync(root);
			assert.throws(() => call(secret), fails("OUTSIDE", secret));
			assert.throws(() => call("../outside/secret.txt"), fails("OUTSIDE"));
			assert.throws(() => call("a/../own.txt"), fails("OUTSIDE"));
			assert.throws(() => call(".."), fails("OUTSIDE"));
			assert.throws(() => call(""), fails("BAD_PATH"));
			assert.throws(() => call("a\0b"), fails("BAD_PATH"));
			assert.throws(() => call(undefined), fails("BAD_PATH"));
			assert.deepEqual(readdirSync(root), before);
			outsideUntouched();
		});

		it(`${name} refuses a linked parent directory and names it`, LINKS, () => {
			writeFileSync(inRoot("own.txt"), "mine");
			mkdirSync(inRoot("a"));
			mkdirSync(join(outside, "sub"));
			writeFileSync(join(outside, "sub", "f"), "theirs");
			for (const target of [outside, "../../outside", "nowhere"]) {
				symlinkSync(target, inRoot("a", "link"));
				assert.throws(() => call("a/link/sub"), fails("LINK", "a/link"));
				assert.throws(() => call("a/link/new/f"), fails("LINK", "a/link"));
				rmSync(inRoot("a", "link"));
			}
			assert.deepEqual(readdirSync(join(outside, "sub")), ["f"]);
			assert.equal(readFileSync(secret, "utf-8"), "theirs");
			assert.deepEqual(readdirSync(outside).sort(), ["secret.txt", "sub"]);
		});

		it(`${name} refuses a parent link that stays in the project`, LINKS, () => {
			writeFileSync(inRoot("own.txt"), "mine");
			mkdirSync(inRoot("real"));
			symlinkSync("real", inRoot("alias"));
			assert.throws(() => call("alias/f"), fails("LINK", "alias"));
			assert.deepEqual(readdirSync(inRoot("real")), []);
		});

		it(`${name} refuses a parent that is a file`, () => {
			writeFileSync(inRoot("own.txt"), "mine");
			assert.throws(
				() => call("own.txt/f"),
				fails("NOT_A_DIRECTORY", "own.txt"),
			);
			assert.equal(text("own.txt"), "mine");
		});
	}

	it("reports a missing root as IO, and creates none", () => {
		const gone = join(root, "gone");
		assert.throws(() => writeProjectFile(gone, "f", "x"), fails("IO"));
		assert.equal(existsSync(gone), false);
	});

	it("accepts a root that is itself a link", LINKS, () => {
		const alias = join(outside, "..", "alias");
		symlinkSync(root, alias);
		writeProjectFile(alias, "a/f", "x");
		assert.equal(text("a", "f"), "x");
	});

	it("escapes control characters in the message, not in .path", () => {
		const rel = "a\u001b[2J\nb/../c";
		assert.throws(
			() => readProjectText(root, rel),
			(e) => {
				assert.equal(e.path, rel);
				assert.doesNotMatch(e.message, /\p{Cc}/u);
				assert.match(e.message, /\\u\{1B\}/);
				return true;
			},
		);
	});
});

describe("project-fs: directories", () => {
	it("returns the real path, null when absent, and creates on request", () => {
		assert.equal(projectDir(root, "a/b"), null);
		assert.deepEqual(readdirSync(root), []);
		const made = projectDir(root, "a/./b/", { create: true });
		assert.equal(made, join(realpathSync.native(root), "a", "b"));
		assert.ok(lstatSync(made).isDirectory());
		assert.equal(projectDir(root, "a/b"), made);
		assert.equal(projectDir(root, "."), realpathSync.native(root));
	});

	it("refuses the directory itself when it is a link or a file", LINKS, () => {
		symlinkSync(outside, inRoot("link"));
		writeFileSync(inRoot("file"), "");
		for (const create of [false, true]) {
			assert.throws(
				() => projectDir(root, "link", { create }),
				fails("LINK", "link"),
			);
			assert.throws(
				() => projectDir(root, "file", { create }),
				fails("NOT_A_DIRECTORY", "file"),
			);
		}
	});

	it("lists entries as they are, without following links", LINKS, () => {
		mkdirSync(inRoot("d", "sub"), { recursive: true });
		writeFileSync(inRoot("d", "f"), "");
		symlinkSync(outside, inRoot("d", "z-link"));
		const want = [
			{ name: "f", type: "file" },
			{ name: "sub", type: "dir" },
			{ name: "z-link", type: "link" },
		];
		assert.deepEqual(listProjectDir(root, "d"), want);
		assert.deepEqual(listProjectDir(root, "."), [{ name: "d", type: "dir" }]);
		assert.equal(listProjectDir(root, "gone"), null);
		assert.throws(
			() => listProjectDir(root, "d/z-link"),
			fails("LINK", "d/z-link"),
		);
		for (const { name, type } of want) {
			assert.equal(projectEntry(root, `d/${name}`), type);
		}
		assert.equal(projectEntry(root, "d/gone"), null);
		assert.equal(projectEntry(root, "gone/gone"), null);
	});
});

describe("project-fs: write", () => {
	it("creates with parents, then replaces, and leaves no temporary file", () => {
		assert.equal(writeProjectFile(root, "a/b/f", "one"), "created");
		assert.equal(writeProjectFile(root, "a/b/f", Buffer.from("2")), "replaced");
		assert.equal(text("a", "b", "f"), "2");
		assert.deepEqual(readdirSync(inRoot("a", "b")), ["f"]);
	});

	it("ifExists refuse keeps what is there, and makes no parent for it", () => {
		const refuse = { ifExists: "refuse" };
		assert.equal(writeProjectFile(root, "f", "one", refuse), "created");
		assert.throws(
			() => writeProjectFile(root, "f", "two", refuse),
			fails("EXISTS", "f"),
		);
		assert.equal(text("f"), "one");
		assert.throws(() => writeProjectFile(root, "g", "", { ifExists: "?" }), {
			name: "TypeError",
		});
	});

	it("replaces a link at the name and leaves its target alone", LINKS, () => {
		writeFileSync(inRoot("inside.txt"), "inside");
		const targets = {
			outside: secret,
			inside: "inside.txt",
			dangling: join(outside, "new.txt"),
			directory: outside,
		};
		for (const [name, target] of Object.entries(targets)) {
			symlinkSync(target, inRoot(name));
			assert.throws(
				() => writeProjectFile(root, name, "x", { ifExists: "refuse" }),
				fails("EXISTS", name),
			);
			assert.equal(readlinkSync(inRoot(name)), target);
			assert.equal(writeProjectFile(root, name, "mine"), "replaced");
			assert.ok(lstatSync(inRoot(name)).isFile());
			assert.equal(text(name), "mine");
		}
		assert.equal(text("inside.txt"), "inside");
		outsideUntouched();
	});

	it("refuses a directory at the name", () => {
		mkdirSync(inRoot("d"));
		assert.throws(() => writeProjectFile(root, "d", "x"), fails("NOT_A_FILE"));
		assert.deepEqual(readdirSync(root), ["d"]);
	});

	it("sets, keeps and defaults the mode", { skip: !POSIX }, () => {
		writeProjectFile(root, "plain", "x");
		assert.equal(mode(inRoot("plain")), 0o666 & ~process.umask());
		// Exact, whatever the umask.
		writeProjectFile(root, "exact", "x", { mode: 0o777 });
		assert.equal(mode(inRoot("exact")), 0o777);
		writeProjectFile(root, "exact", "y");
		assert.equal(mode(inRoot("exact")), 0o777, "a replaced file keeps its own");
		writeProjectFile(root, "exact", "z", { mode: 0o600 });
		assert.equal(mode(inRoot("exact")), 0o600);
	});

	it("reports what the system refuses as IO with its cause", {
		skip: !POSIX || process.getuid?.() === 0,
	}, () => {
		mkdirSync(inRoot("ro"));
		chmodSync(inRoot("ro"), 0o500);
		try {
			assert.throws(
				() => writeProjectFile(root, "ro/f", "x"),
				(e) => fails("IO", "ro/f")(e) && e.cause?.code === "EACCES",
			);
		} finally {
			chmodSync(inRoot("ro"), 0o700);
		}
	});
});

describe("project-fs: append", () => {
	it("creates, then appends", () => {
		assert.equal(appendProjectFile(root, "logs/l", "a\n"), "created");
		assert.equal(appendProjectFile(root, "logs/l", "b\n"), "appended");
		assert.equal(text("logs", "l"), "a\nb\n");
	});

	it("refuses a link at the name and a directory", LINKS, () => {
		writeFileSync(inRoot("inside.txt"), "inside");
		const targets = [secret, "inside.txt", join(outside, "new.txt")];
		for (const target of targets) {
			symlinkSync(target, inRoot("l"));
			assert.throws(
				() => appendProjectFile(root, "l", "x"),
				fails("LINK", "l"),
			);
			rmSync(inRoot("l"));
		}
		assert.throws(() => appendProjectFile(root, ".", "x"), fails("BAD_PATH"));
		mkdirSync(inRoot("d"));
		assert.throws(() => appendProjectFile(root, "d", "x"), fails("NOT_A_FILE"));
		assert.equal(text("inside.txt"), "inside");
		outsideUntouched();
	});
});

describe("project-fs: copy", () => {
	it(
		"copies a trusted file with its mode under the rules of write",
		LINKS,
		() => {
			const src = join(outside, "..", "tool.sh");
			writeFileSync(src, "tool");
			chmodSync(src, 0o755);
			assert.equal(copyIntoProject(root, "bin/tool", src), "created");
			assert.equal(text("bin", "tool"), "tool");
			assert.equal(mode(inRoot("bin", "tool")), 0o755);
			assert.throws(
				() => copyIntoProject(root, "bin/tool", src, { ifExists: "refuse" }),
				fails("EXISTS"),
			);
			symlinkSync(secret, inRoot("link"));
			assert.equal(copyIntoProject(root, "link", src), "replaced");
			assert.equal(text("link"), "tool");
			outsideUntouched();
		},
	);

	it("reports an unreadable source as IO", () => {
		const gone = join(outside, "gone");
		assert.throws(() => copyIntoProject(root, "f", gone), fails("IO", "f"));
		assert.equal(existsSync(inRoot("f")), false);
	});

	it("does not read a project source through a link", LINKS, () => {
		symlinkSync(secret, inRoot("src"));
		assert.throws(
			() => copyWithinProject(root, "src", "dest"),
			fails("LINK", "src"),
		);
		assert.throws(
			() => copyWithinProject(root, "gone", "dest"),
			fails("NOT_FOUND", "gone"),
		);
		writeFileSync(inRoot("own"), "mine");
		assert.throws(
			() => copyWithinProject(root, "own", "dest", { maxBytes: 3 }),
			fails("TOO_LARGE", "own"),
		);
		assert.equal(existsSync(inRoot("dest")), false);
		assert.equal(copyWithinProject(root, "own", "a/dest"), "created");
		assert.equal(text("a", "dest"), "mine");
	});
});

describe("project-fs: remove", () => {
	it("removes a file, reports an absent one, refuses a directory", () => {
		writeFileSync(inRoot("f"), "");
		mkdirSync(inRoot("d"));
		assert.equal(removeProjectFile(root, "f"), true);
		assert.equal(removeProjectFile(root, "f"), false);
		assert.equal(removeProjectFile(root, "gone/f"), false);
		assert.throws(() => removeProjectFile(root, "d"), fails("NOT_A_FILE", "d"));
		assert.ok(existsSync(inRoot("d")));
	});

	it("removes only the link when one is at the name", LINKS, () => {
		for (const remove of [removeProjectFile, removeProjectTree]) {
			for (const target of [secret, outside, "nowhere"]) {
				symlinkSync(target, inRoot("link"));
				assert.equal(remove(root, "link"), true);
				assert.equal(projectEntry(root, "link"), null);
			}
		}
		outsideUntouched();
	});

	it("refuses to remove through a linked parent", LINKS, () => {
		symlinkSync(outside, inRoot("link"));
		mkdirSync(join(outside, "photos"));
		for (const remove of [removeProjectFile, removeProjectTree]) {
			assert.throws(() => remove(root, "link/photos"), fails("LINK", "link"));
			assert.throws(
				() => remove(root, "link/secret.txt"),
				fails("LINK", "link"),
			);
		}
		assert.ok(existsSync(join(outside, "photos")));
		assert.ok(existsSync(secret));
	});

	it("removes a tree without descending into links", LINKS, () => {
		mkdirSync(inRoot("t", "sub"), { recursive: true });
		writeFileSync(inRoot("t", "sub", "f"), "");
		symlinkSync(outside, inRoot("t", "sub", "out"));
		symlinkSync(secret, inRoot("t", "file"));
		symlinkSync("nowhere", inRoot("t", "dangling"));
		assert.equal(removeProjectTree(root, "t"), true);
		assert.deepEqual(readdirSync(root), []);
		outsideUntouched();
	});

	it("removes neither a file nor the root as a tree", () => {
		writeFileSync(inRoot("f"), "");
		assert.throws(
			() => removeProjectTree(root, "f"),
			fails("NOT_A_DIRECTORY", "f"),
		);
		for (const rel of [".", "./", "./."]) {
			assert.throws(() => removeProjectTree(root, rel), fails("BAD_PATH"));
		}
		assert.equal(removeProjectTree(root, "gone"), false);
		assert.ok(existsSync(inRoot("f")));
	});
});

describe("project-fs: read", () => {
	it("reads text up to the cap", () => {
		writeFileSync(inRoot("f"), "caf\u00e9");
		assert.equal(readProjectText(root, "f"), "caf\u00e9");
		assert.equal(readProjectText(root, "f", { maxBytes: 5 }), "caf\u00e9");
		assert.throws(
			() => readProjectText(root, "f", { maxBytes: 4 }),
			fails("TOO_LARGE", "f"),
		);
		writeFileSync(inRoot("empty"), "");
		assert.equal(readProjectText(root, "empty"), "");
		assert.equal(readProjectText(root, "gone"), null);
		assert.equal(readProjectText(root, "gone/gone"), null);
	});

	it("reads neither a link nor a directory", LINKS, () => {
		symlinkSync(secret, inRoot("link"));
		symlinkSync("nowhere", inRoot("dangling"));
		mkdirSync(inRoot("d"));
		assert.throws(() => readProjectText(root, "link"), fails("LINK", "link"));
		assert.throws(() => readProjectText(root, "dangling"), fails("LINK"));
		assert.throws(() => readProjectText(root, "d"), fails("NOT_A_FILE", "d"));
	});

	it("does not wait on a named pipe", { skip: !POSIX }, (t) => {
		if (spawnSync("mkfifo", [inRoot("pipe")]).status !== 0) {
			t.skip("no mkfifo");
			return;
		}
		assert.equal(projectEntry(root, "pipe"), "other");
		assert.throws(() => readProjectText(root, "pipe"), fails("NOT_A_FILE"));
		assert.throws(
			() => appendProjectFile(root, "pipe", "x"),
			fails("NOT_A_FILE"),
		);
		assert.throws(
			() => writeProjectFile(root, "pipe", "x"),
			fails("NOT_A_FILE"),
		);
	});
});

describe("project-fs: toProjectRel", () => {
	it("turns a path into one below the root", LINKS, () => {
		assert.equal(toProjectRel(root, inRoot("a", "b")), "a/b");
		assert.equal(toProjectRel(root, "a/b"), "a/b");
		assert.equal(toProjectRel(root, root), ".");
		const real = realpathSync.native(root);
		assert.equal(toProjectRel(root, join(real, "a")), "a");
		// A name that only starts with two dots does not leave.
		assert.equal(toProjectRel(root, inRoot("..a")), "..a");
	});

	it("accepts the root spelled through a link above it", LINKS, () => {
		const alias = join(dirname(root), "alias");
		symlinkSync(dirname(root), alias);
		const typed = (...parts) => join(alias, "project", ...parts);
		assert.equal(toProjectRel(root, typed()), ".");
		assert.equal(toProjectRel(root, typed("new", "f")), "new/f");
		assert.throws(
			() => toProjectRel(root, join(alias, "outside", "f")),
			fails("OUTSIDE"),
		);

		// Links inside the project keep their own name and are refused, wherever
		// they lead: out of it, to another directory in it, or to its root.
		mkdirSync(inRoot("dir"));
		symlinkSync(outside, inRoot("out"));
		symlinkSync(inRoot("dir"), inRoot("in"));
		symlinkSync(root, inRoot("self"));
		for (const name of ["out", "in", "self"]) {
			const rel = toProjectRel(root, typed(name, "f"));
			assert.equal(rel, `${name}/f`);
			assert.throws(() => writeProjectFile(root, rel, "x"), fails("LINK"));
		}
		outsideUntouched();
	});

	it("throws for anything outside", () => {
		assert.throws(() => toProjectRel(root, secret), fails("OUTSIDE", secret));
		assert.throws(() => toProjectRel(root, "../outside"), fails("OUTSIDE"));
		assert.throws(() => toProjectRel(root, `${root}-2/f`), fails("OUTSIDE"));
	});
});

it("readProjectBytes gives every byte back; absent is null, a limit holds", () => {
	const bytes = Buffer.from([0xff, 0x00, 0x0d, 0x0a, 0x80]);
	writeFileSync(inRoot("raw"), bytes);
	assert.deepEqual(readProjectBytes(root, "raw"), bytes);
	assert.equal(readProjectBytes(root, "gone"), null);
	assert.throws(
		() => readProjectBytes(root, "raw", { maxBytes: 4 }),
		fails("TOO_LARGE", "raw"),
	);
});

it("printable escapes what a terminal would act on", () => {
	assert.equal(printable("a\u001b[31m\nb"), "a\\u{1B}[31m\\u{A}b");
});
