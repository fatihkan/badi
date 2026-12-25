import { execFileSync, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
// The hooks' own rule for runtime directories, shared so backups written by
// `update` are ignored exactly like the ones the backup hook writes.
import { ignoreRuntimeDir } from "../.claude/hooks/_util.mjs";
import { chalk, VERSION } from "./cli.js";

// ─── Semver ───
// Single source for version parsing/bumping (was duplicated: parseVersion in
// lib/data/plugin-manifest.js, identical bumpVersion in release.js + mobile.js,
// ad-hoc split in update-check.js). Strict 3-part parse; trailing
// prerelease/build metadata is tolerated and ignored.

/**
 * Parse a semver string into {major,minor,patch}, or null if unparseable.
 * @param {string} version
 * @returns {{major:number,minor:number,patch:number}|null}
 */
export function parseVersion(version) {
	if (!version || typeof version !== "string") return null;
	const m = version.match(/^(\d+)\.(\d+)\.(\d+)/);
	if (!m) return null;
	return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

/**
 * Bump a semver string by release type. Throws on an unparseable version
 * (fail-fast: the old permissive `.split(".")` produced "1.2.NaN" silently).
 * @param {string} version
 * @param {"major"|"minor"|"patch"} [type="patch"]
 * @returns {string} the bumped version
 */
export function bumpVersion(version, type = "patch") {
	const v = parseVersion(version);
	if (!v) throw new Error(`bumpVersion: unparseable version "${version}"`);
	if (type === "major") return `${v.major + 1}.0.0`;
	if (type === "minor") return `${v.major}.${v.minor + 1}.0`;
	return `${v.major}.${v.minor}.${v.patch + 1}`;
}

/**
 * True if version `a` is strictly greater than `b` (semver). Unparseable
 * operands compare as not-greater (conservative).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function semverGt(a, b) {
	const pa = parseVersion(a);
	const pb = parseVersion(b);
	if (!pa || !pb) return false;
	if (pa.major !== pb.major) return pa.major > pb.major;
	if (pa.minor !== pb.minor) return pa.minor > pb.minor;
	return pa.patch > pb.patch;
}

// ─── URL Security (SSRF) ───

/**
 * Validate a URL: protocol + localhost + private IP range block.
 * All external fetch wrappers on the CLI side must go through this.
 * @param {string} url
 * @returns {URL} parsed URL
 * @throws Error if the host is invalid or forbidden
 */
export function validateUrl(url) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`Invalid URL: ${url}`);
	}
	if (!["http:", "https:"].includes(parsed.protocol)) {
		throw new Error(`Only http/https is supported: ${parsed.protocol}`);
	}
	const host = parsed.hostname.toLowerCase();
	if (
		host === "localhost" ||
		host === "127.0.0.1" ||
		host === "0.0.0.0" ||
		host === "::1"
	) {
		throw new Error("Local addresses are not supported");
	}
	if (/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.)/.test(host)) {
		throw new Error("Private IP addresses are not supported");
	}
	return parsed;
}

// ─── Subprocess Helpers ───

/**
 * Check whether a command exists on the PATH.
 */
export function hasCommand(cmd) {
	try {
		execFileSync("which", [cmd], { stdio: "pipe" });
		return true;
	} catch {
		return false;
	}
}

/**
 * spawnSync wrapper — throws a meaningful error if exit status is not 0.
 * Arguments are always passed as an array (no shell injection).
 */
export function shCapture(cmd, args, opts = {}) {
	const res = spawnSync(cmd, args, { encoding: "utf-8", ...opts });
	if (res.status !== 0) {
		const err = res.stderr || res.stdout || "(unknown error)";
		throw new Error(`${cmd} ${args.join(" ")} failed:\n${err.trim()}`);
	}
	return (res.stdout || "").trim();
}

// ─── HTTP Fetch Wrappers (timeout + SSRF guard) ───

const DEFAULT_UA = "Badi/1.11 (+https://github.com/fatihkan/badi)";

/**
 * Safe fetch with timeout + validateUrl + AbortController.
 * Returns a Response to the caller; the caller reads the body (text/json flexible).
 */
export async function fetchWithTimeout(url, opts = {}) {
	validateUrl(url);
	const {
		timeoutMs = 10000,
		headers = {},
		userAgent = DEFAULT_UA,
		...rest
	} = opts;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, {
			signal: controller.signal,
			headers: { "User-Agent": userAgent, ...headers },
			...rest,
		});
		clearTimeout(timer);
		return res;
	} catch (e) {
		clearTimeout(timer);
		throw new Error(`Fetch: ${e.message}`);
	}
}

/**
 * fetchWithTimeout + JSON parse. Throws on HTTP !ok or parse error.
 */
export async function fetchJsonWithTimeout(url, opts = {}) {
	const res = await fetchWithTimeout(url, opts);
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const text = await res.text();
	try {
		return JSON.parse(text);
	} catch {
		throw new Error("JSON parse error");
	}
}

export function copyRecursive(src, dest, options = {}, baseDest = null) {
	const {
		force = false,
		dryRun = false,
		updateMode = false,
		userCustomizable,
		exclude,
	} = options;
	const rootDest = baseDest || dest;
	let copied = 0;
	let skipped = 0;
	let created = 0;

	if (!existsSync(src)) return { copied, skipped, created };

	const entries = readdirSync(src, { withFileTypes: true });

	for (const entry of entries) {
		const srcPath = join(src, entry.name);
		const destPath = join(dest, entry.name);
		const relFromRoot = relative(rootDest, destPath);

		// Never copy excluded paths from src (e.g. seed files written from
		// a clean template instead — see harness seedUserFiles()).
		if (exclude?.(relFromRoot)) continue;

		// Preserve user-customizable files (even with --force)
		const isUser = userCustomizable?.(relFromRoot);

		if (entry.isDirectory()) {
			if (!existsSync(destPath)) {
				if (!dryRun) {
					mkdirSync(destPath, { recursive: true });
				}
				created++;
				if (dryRun) {
					console.log(
						`  ${chalk.green("+")} ${chalk.cyan("dir")} ${relative(process.cwd(), destPath)}/`,
					);
				}
			}
			const result = copyRecursive(srcPath, destPath, options, rootDest);
			copied += result.copied;
			skipped += result.skipped;
			created += result.created;
		} else {
			if (existsSync(destPath)) {
				// Always skip user files (even with force)
				if (isUser) {
					skipped++;
					continue;
				}
				if (updateMode) {
					if (dryRun) {
						console.log(
							`  ${chalk.gray("-")} ${chalk.dim(relative(process.cwd(), destPath))} (exists, skipped)`,
						);
					}
					skipped++;
				} else if (!force) {
					if (dryRun) {
						console.log(
							`  ${chalk.yellow("~")} ${relative(process.cwd(), destPath)} (exists, skipped)`,
						);
					}
					skipped++;
				} else {
					if (!dryRun) {
						cpSync(srcPath, destPath);
					}
					if (dryRun) {
						console.log(
							`  ${chalk.yellow("!")} ${relative(process.cwd(), destPath)} (overwritten)`,
						);
					}
					copied++;
				}
			} else {
				if (!dryRun) {
					mkdirSync(join(destPath, ".."), { recursive: true });
					cpSync(srcPath, destPath);
				}
				if (dryRun) {
					console.log(
						`  ${chalk.green("+")} ${relative(process.cwd(), destPath)}`,
					);
				}
				copied++;
			}
		}
	}

	return { copied, skipped, created };
}

// ─── Hook scripts: keep the shipped set current ───
//
// Hook scripts are copied into every project, but they are badi's code, not
// user content: a fix in the package does nothing for a project that keeps
// its old copy. They are also one unit. A newer hook beside an older
// _util.mjs dies on a missing export while its imports are linked, which is
// before the fail-safe handler at the top of the hook is registered.

/**
 * True for `hooks` and everything below it, relative to .claude/. `update`
 * leaves these out of the plain copy so that refreshShippedHooks() is the only
 * code that writes them, with --force as well as without.
 */
export function isHookPath(relativePath) {
	const p = relativePath.split(sep).join("/");
	return p === "hooks" || p.startsWith("hooks/");
}

function shippedHookFiles(src, isShipped) {
	const out = [];
	const walk = (dir, rel) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const childRel = `${rel}/${entry.name}`;
			if (!isShipped(childRel)) continue;
			if (entry.isDirectory()) walk(join(dir, entry.name), childRel);
			else if (entry.isFile()) out.push(childRel);
		}
	};
	if (isShipped("hooks") && existsSync(join(src, "hooks"))) {
		walk(join(src, "hooks"), "hooks");
	}
	return out.sort();
}

// Git checks text files out with CRLF on Windows by default, so a committed
// hook can differ from the package in every line ending and still be the same
// script. That one difference is tolerated; latin1 keeps every other byte.
function sameScript(a, b) {
	if (a.equals(b)) return true;
	const lf = (buf) => buf.toString("latin1").replaceAll("\r\n", "\n");
	return lf(a) === lf(b);
}

// Node loads a script from fs.realpathSync(), which collapses "link/.." in a
// link target without following the link, while the kernel follows it. Where
// the two disagree about a directory, the files compared in it are not the
// files that would run, and a refresh would land in the wrong place.
function nodeAgreesWithKernel(path) {
	try {
		const seen = statSync(path, { bigint: true });
		const run = statSync(realpathSync(path), { bigint: true });
		return seen.dev === run.dev && seen.ino === run.ino;
	} catch {
		return false;
	}
}

/**
 * Compare every hook script the package ships with the project's copy.
 *
 * Each file is read once; refreshShippedHooks() backs up and writes these same
 * bytes instead of going back to the path. A project entry that is not a
 * regular file is never read through: Node runs a symlinked script from its
 * real location and imports ./_util.mjs from there, so the bytes behind the
 * link say nothing about what would execute. A linked directory on the way is
 * fine as long as Node and the kernel resolve it to the same place.
 *
 * @param {string} src  the package's .claude/ directory
 * @param {string} destClaude  the project's .claude/ directory
 * @param {(relativePath: string) => boolean} isShipped  filter from harnesses/_shipped.js
 * @returns {{file: string, dest: string, shipped: Buffer, state: string,
 *   previous?: Buffer, linkTarget?: string, reason?: string}[]}
 *   `file` is relative to .claude/ with forward slashes; `state` is one of
 *   current | missing | differs | link | blocked.
 */
export function compareShippedHooks(src, destClaude, isShipped) {
	const agreed = new Map();
	// Every existing directory from .claude/ down to the one holding the file.
	const dirsAgree = (parts) => {
		let dir = destClaude;
		for (let i = 0; ; i++) {
			if (!existsSync(dir)) return true; // nothing below it can run yet
			if (!agreed.has(dir)) agreed.set(dir, nodeAgreesWithKernel(dir));
			if (!agreed.get(dir)) return false;
			if (i >= parts.length - 1) return true;
			dir = join(dir, parts[i]);
		}
	};
	return shippedHookFiles(src, isShipped).map((file) => {
		const parts = file.split("/");
		const dest = join(destClaude, ...parts);
		const entry = { file, dest, shipped: readFileSync(join(src, ...parts)) };
		if (!dirsAgree(parts)) {
			const reason =
				"is behind a symbolic link that Node resolves to a different place";
			return { ...entry, state: "blocked", reason };
		}
		let stat;
		try {
			stat = lstatSync(dest);
		} catch {
			return { ...entry, state: "missing" };
		}
		if (stat.isSymbolicLink()) {
			let linkTarget = "(unreadable)";
			try {
				linkTarget = readlinkSync(dest);
			} catch {
				/* reported without its target */
			}
			return { ...entry, state: "link", linkTarget };
		}
		if (!stat.isFile()) {
			const reason = stat.isDirectory()
				? "is a directory"
				: "is not a regular file";
			return { ...entry, state: "blocked", reason };
		}
		let previous;
		try {
			previous = readFileSync(dest);
		} catch (e) {
			const reason = `cannot be read: ${e.code || e.message}`;
			return { ...entry, state: "blocked", reason };
		}
		return sameScript(previous, entry.shipped)
			? { ...entry, state: "current" }
			: { ...entry, state: "differs", previous };
	});
}

// The project is untrusted input. A `backups` entry that is a link would send
// copies of project files, and a catch-all .gitignore, wherever it points, so
// every level badi writes through has to be a real directory.
function realDirProblem(path) {
	let stat;
	try {
		stat = lstatSync(path);
	} catch {
		return null; // absent: created on demand
	}
	if (stat.isSymbolicLink()) return "is a symbolic link";
	return stat.isDirectory() ? null : "is not a directory";
}

// rename() swaps the directory entry, so a link at `dest` is replaced instead
// of written through and a running hook never sees a half-written file.
// Windows refuses to rename over a file another process holds open; removing
// the old entry first gets past that.
function replaceFile(tmp, dest) {
	try {
		renameSync(tmp, dest);
	} catch {
		rmSync(dest, { force: true });
		renameSync(tmp, dest);
	}
}

const pad2 = (n) => String(n).padStart(2, "0");

/**
 * Bring the project's hook scripts in line with the package, as one unit.
 *
 * Nothing is replaced unless every stale file can be: the previous copies are
 * saved first, the new files are staged next to their targets, and only then
 * moved into place. Helper modules go first, because an older hook keeps
 * working with a newer _util.mjs but not the other way round. Hook files the
 * package does not ship are never touched.
 *
 * @param {object} opts
 * @param {string} opts.src  the package's .claude/ directory
 * @param {string} opts.destClaude  the project's .claude/ directory
 * @param {(relativePath: string) => boolean} opts.isShipped
 * @param {boolean} [opts.dryRun]  report only, change nothing
 * @param {Date} [opts.now]  clock for the backup directory name (tests)
 * @returns {{unchanged: number, refreshed: {file: string, was: string}[],
 *   backupDir: string|null, backedUp: string[], notes: string[],
 *   error: string|null}}
 *   `refreshed` lists what was (or with dryRun, would be) written; `was` is
 *   missing | differs | link. `error` says why the set could not be brought
 *   up to date; `refreshed` is then empty unless a move failed half way.
 */
export function refreshShippedHooks({
	src,
	destClaude,
	isShipped,
	dryRun = false,
	now = new Date(),
}) {
	const all = compareShippedHooks(src, destClaude, isShipped);
	const stale = all.filter((h) => h.state !== "current");
	const out = {
		unchanged: all.length - stale.length,
		refreshed: [],
		backupDir: null,
		backedUp: [],
		notes: [],
		error: null,
	};
	if (stale.length === 0) return out;

	const blocked = stale.find((h) => h.state === "blocked");
	if (blocked) {
		out.error = `.claude/${blocked.file} ${blocked.reason}`;
		return out;
	}

	// Named from the local clock, so the directory reads as the time the user
	// ran the update. It sits in the tree the backup hooks already prune.
	const toBackUp = stale.filter((h) => h.state === "differs");
	const backupsRoot = join(destClaude, "backups");
	const dayDir = join(
		backupsRoot,
		`${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`,
	);
	const stamp = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
	let backupDir = join(dayDir, `hooks-before-update-${stamp}`);
	if (toBackUp.length > 0) {
		for (const dir of [backupsRoot, dayDir]) {
			const problem = realDirProblem(dir);
			if (problem) {
				out.error = `the backup location ${dir} ${problem}`;
				return out;
			}
		}
	}

	const report = () => {
		out.backupDir = toBackUp.length > 0 ? backupDir : null;
		out.backedUp = toBackUp.map((h) => h.file);
		out.notes = stale
			.filter((h) => h.state === "link")
			.map(
				(h) =>
					`.claude/${h.file}: a symbolic link (to ${h.linkTarget}) is replaced by a regular file; nothing is read from or written to the link target`,
			);
	};
	if (dryRun) {
		out.refreshed = stale.map((h) => ({ file: h.file, was: h.state }));
		report();
		return out;
	}

	const staged = [];
	const unstage = () => {
		for (const s of staged) {
			try {
				rmSync(s.tmp, { force: true });
			} catch {
				/* a leftover staging file is harmless */
			}
		}
	};
	try {
		if (toBackUp.length > 0) {
			mkdirSync(dayDir, { recursive: true });
			ignoreRuntimeDir(backupsRoot);
			// Never reuse a directory: a second update in the same second
			// must not overwrite the copies the first one saved.
			for (let n = 2; ; n++) {
				try {
					mkdirSync(backupDir);
					break;
				} catch (e) {
					if (e.code !== "EEXIST" || n > 50) throw e;
					backupDir = join(dayDir, `hooks-before-update-${stamp}-${n}`);
				}
			}
			for (const h of toBackUp) {
				const to = join(backupDir, ...h.file.split("/").slice(1));
				mkdirSync(dirname(to), { recursive: true });
				writeFileSync(to, h.previous, { flag: "wx" });
			}
		}
		for (const h of stale) {
			mkdirSync(dirname(h.dest), { recursive: true });
			const tmp = join(
				dirname(h.dest),
				`.${basename(h.dest)}.badi-update-${process.pid}`,
			);
			staged.push({ ...h, tmp });
			rmSync(tmp, { force: true });
			writeFileSync(tmp, h.shipped, { flag: "wx", mode: 0o755 });
		}
	} catch (e) {
		unstage();
		out.error = e.message;
		return out;
	}

	const isHelper = (h) => Number(basename(h.file).startsWith("_"));
	const failed = [];
	for (const s of [...staged].sort((a, b) => isHelper(b) - isHelper(a))) {
		try {
			replaceFile(s.tmp, s.dest);
			out.refreshed.push({ file: s.file, was: s.state });
		} catch (e) {
			failed.push(`.claude/${s.file} (${e.code || e.message})`);
		}
	}
	unstage();
	out.refreshed.sort((a, b) => a.file.localeCompare(b.file));
	report();
	if (failed.length > 0) {
		out.error = `could not replace ${failed.join(", ")}`;
	}
	return out;
}

/**
 * The hook half of `update` for a harness that installs .claude/hooks: refresh
 * the shipped set and fold the outcome into the copy result as `result.hooks`.
 */
export function updateHookScripts(
	result,
	{ src, destClaude, isShipped, force = false, dryRun = false },
) {
	const hooks = refreshShippedHooks({ src, destClaude, isShipped, dryRun });
	result.hooks = hooks;
	result.copied += hooks.refreshed.length;
	// With --force `skipped` counts user files; an unchanged hook is not one.
	if (!force) result.skipped += hooks.unchanged;
	return result;
}

/**
 * Doctor check shared by the harnesses that install .claude/hooks.
 *
 * @returns {true | {detail: string[]}}  true when every shipped hook script in
 *   the project matches the package; otherwise what differs and how to fix it
 */
export function checkShippedHooks(src, destClaude, isShipped) {
	const all = compareShippedHooks(src, destClaude, isShipped);
	if (all.length === 0) {
		return { detail: ["the installed badi package holds no hook scripts"] };
	}
	const stale = all.filter((h) => h.state !== "current");
	if (stale.length === 0) return true;
	const KIND = { differs: "differ", missing: "missing", link: "symbolic link" };
	const groups = new Map();
	for (const h of stale) {
		const kind = KIND[h.state] ?? h.reason;
		groups.set(kind, [...(groups.get(kind) ?? []), h.file]);
	}
	const detail = [...groups].map(
		([kind, files]) => `${kind}: ${files.join(", ")}`,
	);
	// "Differ" also covers a project whose hooks come from a newer badi than
	// this one, so the fix names the version it would install.
	detail.push(
		`fix: badi update  (installs the hook scripts of badi ${VERSION}; previous copies go to .claude/backups/)`,
	);
	return { detail };
}

export function countFiles(dir, ext = null) {
	if (!existsSync(dir)) return 0;
	let count = 0;
	const entries = readdirSync(dir, { withFileTypes: true });
	for (const entry of entries) {
		if (entry.isDirectory()) {
			count += countFiles(join(dir, entry.name), ext);
		} else if (!ext || extname(entry.name) === ext) {
			count++;
		}
	}
	return count;
}

export function listMdFiles(dir) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((f) => f.endsWith(".md"))
		.sort();
}

export function listDirs(dir) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => d.name)
		.sort();
}
