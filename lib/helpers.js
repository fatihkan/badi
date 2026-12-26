import { execFileSync, spawnSync } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { BlockList, isIP } from "node:net";
import {
	basename,
	dirname,
	extname,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
// The hooks' own rule for runtime directories, shared so backups written by
// `update` are ignored exactly like the ones the backup hook writes.
import { ignoreRuntimeDir } from "../.claude/hooks/_util.mjs";
import { chalk, TEMPLATE_DIR, VERSION } from "./cli.js";
import {
	copyIntoProject,
	ProjectFsError,
	projectDir,
	projectEntry,
} from "./project-fs.js";
import { printable } from "./watchers/printable.js";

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

const ipv4List = (...subnets) => {
	const list = new BlockList();
	for (const [net, prefix] of subnets) list.addSubnet(net, prefix, "ipv4");
	return list;
};
const ipv6List = (...subnets) => {
	const list = new BlockList();
	for (const [net, prefix] of subnets) list.addSubnet(net, prefix, "ipv6");
	return list;
};

// "local" is this machine, "private" everything else that is not a public
// host. 198.18.0.0/15 is left out on purpose: local proxies that answer DNS
// themselves hand out addresses from it for every public name.
const LOCAL_V4 = ipv4List(["0.0.0.0", 8], ["127.0.0.0", 8]);
const PRIVATE_V4 = ipv4List(
	["10.0.0.0", 8],
	["100.64.0.0", 10], // carrier-grade NAT, also overlay networks
	["169.254.0.0", 16], // link-local, cloud metadata services
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.168.0.0", 16],
	["224.0.0.0", 4], // multicast
	["240.0.0.0", 4], // reserved, broadcast
);
// ::/96 holds the unspecified address, the loopback and the obsolete
// IPv4-compatible form.
const LOCAL_V6 = ipv6List(["::", 96]);
const PRIVATE_V6 = ipv6List(
	["fc00::", 7],
	["fe80::", 10],
	["fec0::", 10], // the old site-local range
	["ff00::", 8], // multicast
	["64:ff9b:1::", 48], // NAT64 with a locally chosen prefix
);

// The IPv4 address an IPv6 address stands for, or null. The packet ends up at
// that address, so it is the one that has to be judged.
function embeddedIPv4(address) {
	// The URL parser writes every spelling in one form: hex groups, one "::".
	const text = new URL(`http://[${address}]/`).hostname.slice(1, -1);
	const [head, tail] = text
		.split("::")
		.map((part) => part.split(":").filter(Boolean));
	const zeros = tail ? 8 - head.length - tail.length : 0;
	const g = [...head, ...Array(zeros).fill("0"), ...(tail ?? [])].map((x) =>
		Number.parseInt(x, 16),
	);
	const v4 = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
	const prefix = g
		.slice(0, 6)
		.map((x) => x.toString(16))
		.join(":");
	if (
		prefix === "0:0:0:0:0:ffff" || // IPv4-mapped
		prefix === "0:0:0:0:ffff:0" || // IPv4-translated
		prefix === "64:ff9b:0:0:0:0" // NAT64
	) {
		return v4(g[6], g[7]);
	}
	return g[0] === 0x2002 ? v4(g[1], g[2]) : null; // 6to4
}

/**
 * Say why an IP address must not be fetched from, or null when it is a public
 * one. Compares parsed addresses, so the spelling does not matter.
 * @param {string} address  IPv4 or IPv6, without brackets
 * @returns {string|null}
 */
export function refusedAddressReason(address) {
	const LOCAL = "Local addresses are not supported";
	const PRIVATE = "Private IP addresses are not supported";
	const ip = String(address).split("%")[0]; // a zone id names an interface
	const family = isIP(ip);
	// A resolver answer that is no address cannot be vouched for.
	if (family === 0) return "Not an IP address";
	if (family === 4) {
		if (LOCAL_V4.check(ip, "ipv4")) return LOCAL;
		return PRIVATE_V4.check(ip, "ipv4") ? PRIVATE : null;
	}
	const inner = embeddedIPv4(ip);
	if (inner) return refusedAddressReason(inner);
	if (LOCAL_V6.check(ip, "ipv6")) return LOCAL;
	return PRIVATE_V6.check(ip, "ipv6") ? PRIVATE : null;
}

// The host of a parsed URL as net and dns take it: no brackets around IPv6.
const bareHost = (parsed) => parsed.hostname.replace(/^\[|\]$/g, "");

/**
 * Validate a URL: protocol + localhost + private IP range block.
 * All external fetch wrappers on the CLI side must go through this. It sees
 * only what the URL says; fetchWithTimeout() also checks what a host name
 * resolves to, and every redirect.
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
	const host = bareHost(parsed).toLowerCase().replace(/\.$/, "");
	if (host === "localhost" || host.endsWith(".localhost")) {
		throw new Error("Local addresses are not supported");
	}
	const reason = isIP(host) ? refusedAddressReason(host) : null;
	if (reason) throw new Error(reason);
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

const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

// dns.lookup cannot be cancelled, so the timeout stops waiting for it instead.
function untilAborted(promise, signal) {
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		if (signal.aborted) onAbort();
		signal.addEventListener("abort", onAbort, { once: true });
		promise
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", onAbort));
	});
}

// validateUrl() plus the addresses behind a host name. One refused address is
// enough: which of them the connection picks is not ours to decide. fetch()
// resolves the name again, so a name that changes its answer in between is
// not caught here.
async function checkTarget(url, lookup, signal) {
	const parsed = validateUrl(url);
	const host = bareHost(parsed);
	if (isIP(host)) return parsed;
	const found = await untilAborted(lookup(host, { all: true }), signal);
	if (found.length === 0) throw new Error(`${host} has no address`);
	for (const { address } of found) {
		const reason = refusedAddressReason(address);
		if (reason) throw new Error(`${host} resolves to ${address}: ${reason}`);
	}
	return parsed;
}

// What fetch() itself changes when it follows a redirect.
function nextRequest(init, status, from, to) {
	const headers = new Headers(init.headers);
	const next = { ...init, headers };
	const method = (init.method ?? "GET").toUpperCase();
	if (
		(status === 303 && method !== "GET" && method !== "HEAD") ||
		((status === 301 || status === 302) && method === "POST")
	) {
		next.method = "GET";
		delete next.body;
		for (const name of [...headers.keys()]) {
			if (name.startsWith("content-")) headers.delete(name);
		}
	}
	if (from.origin !== to.origin) {
		// Credentials were meant for the first host only.
		for (const name of ["authorization", "cookie", "proxy-authorization"]) {
			headers.delete(name);
		}
	}
	return next;
}

/**
 * Safe fetch with timeout + SSRF guard + AbortController.
 * Returns a Response to the caller; the caller reads the body (text/json flexible).
 *
 * The URL may come from a file in the project, so the target is checked before
 * every request: validateUrl(), then the addresses its host name resolves to.
 * Redirects are followed here, at most five, with the same check on each.
 *
 * @param {string} url
 * @param {object} [opts]  fetch options, plus timeoutMs and userAgent;
 *   fetchImpl and lookup stand in for fetch and dns.lookup in tests
 */
export async function fetchWithTimeout(url, opts = {}) {
	validateUrl(url);
	const {
		timeoutMs = 10000,
		headers = {},
		userAgent = DEFAULT_UA,
		redirect = "follow",
		fetchImpl = fetch,
		lookup = dnsLookup,
		...rest
	} = opts;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		let target = url;
		let init = {
			signal: controller.signal,
			headers: { "User-Agent": userAgent, ...headers },
			...rest,
			redirect: "manual",
		};
		for (let hops = 0; ; hops++) {
			const parsed = await checkTarget(target, lookup, controller.signal);
			const res = await fetchImpl(target, init);
			const location = REDIRECT_STATUS.has(res.status)
				? res.headers.get("location")
				: null;
			if (!location || redirect === "manual") return res;
			// The body of a redirect is not read; let go of its connection.
			await res.body?.cancel().catch(() => {});
			if (redirect === "error") throw new Error("unexpected redirect");
			if (hops >= MAX_REDIRECTS) {
				throw new Error(`more than ${MAX_REDIRECTS} redirects`);
			}
			if (!URL.canParse(location, parsed)) {
				throw new Error(`redirect to an invalid URL: ${location}`);
			}
			const next = new URL(location, parsed);
			init = nextRequest(init, res.status, parsed, next);
			target = next.href;
		}
	} catch (e) {
		throw new Error(`Fetch: ${e.message}`);
	} finally {
		clearTimeout(timer);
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

// Every directory of the project the copy would go into, checked before the
// first write: a link found half way would leave a partial install behind.
function checkCopyDirs(src, root, rel, isSkipped) {
	if (projectDir(root, rel) === null) return; // nothing below it either
	for (const entry of readdirSync(src, { withFileTypes: true })) {
		const childRel = `${rel}/${entry.name}`;
		if (!entry.isDirectory() || isSkipped(childRel)) continue;
		checkCopyDirs(join(src, entry.name), root, childRel, isSkipped);
	}
}

/**
 * Copy a directory of the package into the project: `init` and `update` for
 * the harnesses that install .claude/.
 *
 * The project is untrusted input and can hold symbolic links. A directory the
 * copy would go into that is a link, or not a directory, stops it before
 * anything is written. A link, or anything else that is not a regular file, at
 * the name of a file is left alone with a warning, with `force` as well.
 *
 * @param {string} src  directory in the package (trusted)
 * @param {string} dest  directory to copy to, directly below the project root
 * @param {object} [options]
 * @param {boolean} [options.force]  overwrite existing files
 * @param {boolean} [options.dryRun]  report only, change nothing
 * @param {boolean} [options.updateMode]  keep existing files, whatever `force`
 * @param {(relativePath: string) => boolean} [options.userCustomizable]
 *   files that are kept even with `force`; relative to `dest`
 * @param {(relativePath: string) => boolean} [options.exclude]
 *   paths that are not copied; relative to `dest`
 * @param {(relativePath: string) => boolean} [options.alsoCheck]
 *   excluded paths whose directories have to be real ones all the same,
 *   because the caller writes there right after the copy
 * @returns {{copied: number, skipped: number, created: number}}
 * @throws {ProjectFsError}  see lib/project-fs.js
 */
export function copyRecursive(src, dest, options = {}) {
	const {
		force = false,
		dryRun = false,
		updateMode = false,
		userCustomizable,
		exclude,
		alsoCheck,
	} = options;
	const out = { copied: 0, skipped: 0, created: 0 };
	if (!existsSync(src)) return out;

	const destDir = resolve(dest);
	const root = dirname(destDir);
	const top = basename(destDir);
	// The callbacks take paths relative to dest, in the platform's spelling.
	const fromDest = (rel) =>
		rel
			.slice(top.length + 1)
			.split("/")
			.join(sep);
	const isExcluded = (rel) => Boolean(exclude?.(fromDest(rel)));

	if (!dryRun) mkdirSync(root, { recursive: true });
	// Only a dry run can still be without a project directory here.
	const rootExists = existsSync(root);
	if (rootExists) {
		try {
			checkCopyDirs(
				src,
				root,
				top,
				(rel) => isExcluded(rel) && !alsoCheck?.(fromDest(rel)),
			);
		} catch (e) {
			if (e instanceof ProjectFsError) {
				e.message += `. Nothing was copied into ${top}/: put a real directory there (or remove the entry) and run the command again`;
			}
			throw e;
		}
	}
	const entryAt = (rel) => (rootExists ? projectEntry(root, rel) : null);

	const copyDir = (srcDir, dirRel) => {
		for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
			const srcPath = join(srcDir, entry.name);
			const rel = `${dirRel}/${entry.name}`;
			// Never copy excluded paths from src (e.g. seed files written from
			// a clean template instead — see harness seedUserFiles()).
			if (isExcluded(rel)) continue;
			const shown = relative(process.cwd(), join(root, rel));
			const existing = entryAt(rel);

			if (entry.isDirectory()) {
				if (existing === null) {
					if (dryRun) {
						console.log(`  ${chalk.green("+")} ${chalk.cyan("dir")} ${shown}/`);
					} else {
						projectDir(root, rel, { create: true });
					}
					out.created++;
				}
				copyDir(srcPath, rel);
				continue;
			}

			if (existing === null) {
				if (dryRun) console.log(`  ${chalk.green("+")} ${shown}`);
				else copyIntoProject(root, rel, srcPath, { ifExists: "refuse" });
				out.copied++;
				continue;
			}
			if (existing !== "file") {
				const what =
					existing === "link" ? "a symbolic link" : "not a regular file";
				console.log(
					`  ${chalk.yellow("!!")} ${rel} is ${what}: skipped, nothing is written there`,
				);
				out.skipped++;
				continue;
			}
			// Preserve user-customizable files (even with --force)
			if (userCustomizable?.(fromDest(rel))) {
				out.skipped++;
				continue;
			}
			if (updateMode || !force) {
				if (dryRun) {
					const line = updateMode
						? `${chalk.gray("-")} ${chalk.dim(shown)}`
						: `${chalk.yellow("~")} ${shown}`;
					console.log(`  ${line} (exists, skipped)`);
				}
				out.skipped++;
				continue;
			}
			if (dryRun) {
				console.log(`  ${chalk.yellow("!")} ${shown} (overwritten)`);
			} else {
				copyIntoProject(root, rel, srcPath);
			}
			out.copied++;
		}
	};
	copyDir(src, top);
	return out;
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

/**
 * The file in .claude/hooks/ that records which badi wrote the hook scripts.
 * The comparison below only knows "differs"; the stamp says which side is
 * ahead, so an older badi does not put its scripts over a newer set.
 */
export const HOOKS_STAMP_FILE = ".badi-hooks-version";

/**
 * True for the version stamp, relative to .claude/. It is a note about the
 * hook scripts, not one of them: it is never compared, and the harnesses leave
 * it out of every copy, because a stamp lying in the package source says
 * nothing about the project it would land in.
 */
export function isHookStampPath(relativePath) {
	return relativePath.split(sep).join("/") === `hooks/${HOOKS_STAMP_FILE}`;
}

function shippedHookFiles(src, isShipped) {
	const out = [];
	const walk = (dir, rel) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const childRel = `${rel}/${entry.name}`;
			if (!isShipped(childRel) || isHookStampPath(childRel)) continue;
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
 * Build the check for the directories a hook script sits in: every existing
 * one from .claude/ down to the one holding the file.
 *
 * The project is untrusted input, and .claude or .claude/hooks may be a link.
 * Any link is refused, one that stays inside the project included: the same
 * rule as for every other write, see lib/project-fs.js.
 *
 * @returns {(parts: string[]) => null | {reason: string, at?: string}}
 *   null when the directories are usable; `at` names the directory the reason
 *   is about, when it is about one directory rather than each file below it
 */
function hookDirCheck(destClaude) {
	const inspect = (dir, at) => {
		let stat;
		try {
			stat = lstatSync(dir, { throwIfNoEntry: false });
		} catch (e) {
			return { at, reason: `cannot be read: ${e.code || e.message}` };
		}
		if (!stat) return "absent"; // nothing below it can run yet
		if (stat.isSymbolicLink()) {
			const reason =
				"is a symbolic link; badi does not follow links inside a project";
			return { at, reason };
		}
		if (!stat.isDirectory()) return { at, reason: "is not a directory" };
		// The project itself may sit behind a link; that is the user's choice.
		if (!nodeAgreesWithKernel(dir)) {
			const reason =
				"is behind a symbolic link that Node resolves to a different place";
			return { reason };
		}
		return null;
	};
	const seen = new Map();
	return (parts) => {
		let dir = destClaude;
		let at = ".claude";
		for (let i = 0; ; i++) {
			if (!seen.has(dir)) seen.set(dir, inspect(dir, at));
			const found = seen.get(dir);
			if (found === "absent") return null;
			if (found) return found;
			if (i >= parts.length - 1) return null;
			dir = join(dir, parts[i]);
			at = `${at}/${parts[i]}`;
		}
	};
}

/**
 * Compare every hook script the package ships with the project's copy.
 *
 * Each file is read once; refreshShippedHooks() backs up and writes these same
 * bytes instead of going back to the path. A project entry that is not a
 * regular file is never read through: Node runs a symlinked script from its
 * real location and imports ./_util.mjs from there, so the bytes behind the
 * link say nothing about what would execute. A linked directory on the way
 * blocks every script below it.
 *
 * @param {string} src  the package's .claude/ directory
 * @param {string} destClaude  the project's .claude/ directory
 * @param {(relativePath: string) => boolean} isShipped  filter from harnesses/_shipped.js
 * @returns {{file: string, dest: string, shipped: Buffer, state: string,
 *   previous?: Buffer, linkTarget?: string, reason?: string, at?: string}[]}
 *   `file` is relative to .claude/ with forward slashes; `state` is one of
 *   current | missing | differs | link | blocked. A blocked entry carries the
 *   `reason`, and `at` when the reason is about a directory above the file.
 */
export function compareShippedHooks(src, destClaude, isShipped) {
	const dirProblem = hookDirCheck(destClaude);
	return shippedHookFiles(src, isShipped).map((file) => {
		const parts = file.split("/");
		const dest = join(destClaude, ...parts);
		const entry = { file, dest, shipped: readFileSync(join(src, ...parts)) };
		const problem = dirProblem(parts);
		if (problem) return { ...entry, state: "blocked", ...problem };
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
// of written through and a running hook never sees a half-written file. A
// rename that fails leaves the old file where it was.
//
// Windows alone refuses to rename over a file another process holds open;
// there, removing the old entry first gets past that. If the move still
// fails, the bytes read earlier are written back, so the set keeps the script
// it had instead of a hole.
function replaceFile(tmp, dest, { rename = renameSync, previous } = {}) {
	try {
		rename(tmp, dest);
	} catch (e) {
		if (process.platform !== "win32") throw e;
		rmSync(dest, { force: true });
		try {
			rename(tmp, dest);
		} catch (again) {
			if (previous) {
				try {
					writeFileSync(dest, previous, { flag: "wx", mode: 0o755 });
				} catch {
					/* the copy in the backup directory is what is left */
				}
			}
			throw again;
		}
	}
}

/**
 * The badi version that wrote the project's hook scripts, or null.
 *
 * The project is untrusted input: only a small regular file holding one plain
 * version counts. A link, a directory, a long file or any other text reads as
 * "no stamp".
 */
export function readHooksStamp(destClaude) {
	const file = join(destClaude, "hooks", HOOKS_STAMP_FILE);
	try {
		const stat = lstatSync(file);
		if (!stat.isFile() || stat.size > 32) return null;
		const bytes = readFileSync(file);
		if (bytes.length > 32) return null;
		const text = bytes.toString("utf-8").trim();
		return /^\d+\.\d+\.\d+$/.test(text) ? text : null;
	} catch {
		return null;
	}
}

// The package's own .claude/ is the copy source and, in a source checkout, a
// badi project as well. A stamp written there would ship in the next tarball.
function isPackageHooksDir(destClaude, src) {
	const same = (a, b) => {
		try {
			return realpathSync.native(a) === realpathSync.native(b);
		} catch {
			return false;
		}
	};
	return [src, TEMPLATE_DIR].some(
		(pkg) =>
			same(destClaude, pkg) ||
			same(join(destClaude, "hooks"), join(pkg, "hooks")),
	);
}

/**
 * Write the stamp for a hook set that matches this badi. The caller has
 * established that it does.
 *
 * @param {boolean} overwrite  false leaves a stamp of a newer badi alone: the
 *   scripts are the same bytes, and the newer version is still who wrote them
 * @returns {{written: boolean, problem: string|null}}
 */
function recordHooksStamp({ src, destClaude, version, overwrite }) {
	const none = { written: false, problem: null };
	const v = parseVersion(version);
	if (!v || isPackageHooksDir(destClaude, src)) return none;
	const text = `${v.major}.${v.minor}.${v.patch}`;
	const stamp = readHooksStamp(destClaude);
	if (stamp === text) return none;
	if (!overwrite && stamp && semverGt(stamp, text)) return none;

	const hooksDir = join(destClaude, "hooks");
	const tmp = join(hooksDir, `${HOOKS_STAMP_FILE}.badi-update-${process.pid}`);
	try {
		rmSync(tmp, { force: true });
		writeFileSync(tmp, `${text}\n`, { flag: "wx" });
		// Through a rename, like the scripts: a link planted at the stamp's
		// path is replaced, never written through.
		replaceFile(tmp, join(hooksDir, HOOKS_STAMP_FILE));
		return { written: true, problem: null };
	} catch (e) {
		try {
			rmSync(tmp, { force: true });
		} catch {
			/* a leftover staging file is harmless */
		}
		return { written: false, problem: e.code || e.message };
	}
}

/**
 * The stamp half of `init`: after the hook scripts were copied, record this
 * badi as their writer, but only for a set that really matches it. An install
 * without --force keeps the hook scripts a project already has, and those may
 * come from any version.
 *
 * @param {object} opts
 * @param {string} opts.src  the package's .claude/ directory
 * @param {string} opts.destClaude  the project's .claude/ directory
 * @param {(relativePath: string) => boolean} opts.isShipped
 * @param {boolean} [opts.force]  the install overwrote the hook scripts, so
 *   this badi wrote them even where the stamp named a newer one
 * @param {string} [opts.version]  the version to record (tests)
 * @returns {boolean}  true when the stamp was written
 */
export function stampInstalledHooks({
	src,
	destClaude,
	isShipped,
	force = false,
	version = VERSION,
}) {
	const all = compareShippedHooks(src, destClaude, isShipped);
	if (all.length === 0 || all.some((h) => h.state !== "current")) return false;
	return recordHooksStamp({ src, destClaude, version, overwrite: force })
		.written;
}

/**
 * Make the project's hook scripts executable. A no-op on Windows; .mjs files
 * run through node and need no bit, .sh is kept for old installs.
 *
 * chmod follows links, so an entry that is not a regular file is skipped: the
 * mode it would change belongs to a file somewhere else. For the same reason
 * nothing is touched behind a linked .claude or .claude/hooks.
 */
export function chmodHookScripts(destClaude) {
	const hooksDir = join(destClaude, "hooks");
	if (hookDirCheck(destClaude)(["hooks", "*"])) return;
	let names;
	try {
		names = readdirSync(hooksDir);
	} catch {
		return;
	}
	for (const name of names) {
		if (!name.endsWith(".sh") && !name.endsWith(".mjs")) continue;
		const file = join(hooksDir, name);
		try {
			if (lstatSync(file).isFile()) chmodSync(file, 0o755);
		} catch {
			/* Windows: no-op */
		}
	}
}

const pad2 = (n) => String(n).padStart(2, "0");

// hooks-before-update-<YYYY-MM-DD>-<HHMMSS>[-n], the directories written below.
const HOOK_BACKUP_NAME =
	/^hooks-before-update-(\d{4}-\d{2}-\d{2}-\d{6})(?:-(\d+))?$/;
const HOOK_BACKUPS_KEPT = 5;

/**
 * Keep the newest hook backups and remove the older ones.
 *
 * The backup hooks leave every hooks-before-update-* entry alone, so this is
 * the only place these directories are pruned. Age is read from the name,
 * which is the local time of the update; a second update in the same second
 * carries a counter. Only a real directory with exactly such a name counts or
 * is removed: a link, a file or a renamed copy is not ours to judge.
 *
 * @param {string} backupsRoot  the project's .claude/backups directory
 * @param {string} justWritten  name of the directory this update wrote; kept
 *   even when the clock puts it behind five others
 * @returns {string[]}  names of the directories that were removed
 */
function pruneHookBackups(backupsRoot, justWritten) {
	let names;
	try {
		names = readdirSync(backupsRoot);
	} catch {
		return [];
	}
	const dirs = [];
	for (const name of names) {
		const m = HOOK_BACKUP_NAME.exec(name);
		if (!m) continue;
		try {
			if (!lstatSync(join(backupsRoot, name)).isDirectory()) continue;
		} catch {
			continue;
		}
		dirs.push({ name, at: m[1], n: Number(m[2] ?? 1) });
	}
	// Newest first.
	dirs.sort((a, b) => (a.at === b.at ? b.n - a.n : a.at < b.at ? 1 : -1));
	const removed = [];
	for (const dir of dirs.slice(HOOK_BACKUPS_KEPT)) {
		if (dir.name === justWritten) continue;
		try {
			// rmSync unlinks a link it meets instead of descending into it.
			rmSync(join(backupsRoot, dir.name), { recursive: true });
			removed.push(dir.name);
		} catch {
			/* still there: the next update tries again */
		}
	}
	return removed.sort();
}

/**
 * The backup directory of one `badi update` run:
 * .claude/backups/hooks-before-update-<date>-<time>/, named from the local
 * clock so that it reads as the time the user ran the update. The hook refresh
 * and the settings.json rewrite share it; nothing is created before create().
 *
 * It sits directly under backups/, where the backup hooks skip it; prune()
 * decides how long the older ones stay.
 */
export function hookBackup(destClaude, now = new Date()) {
	const root = join(destClaude, "backups");
	const name = `hooks-before-update-${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
	let dir = join(root, name);
	let created = false;
	let rootIsNew = false;
	return {
		get dir() {
			return dir;
		},
		get created() {
			return created;
		},
		/** Why nothing can be saved there, or null. */
		problem() {
			const reason = realDirProblem(root);
			return reason ? `the backup location ${root} ${reason}` : null;
		},
		create() {
			if (created) return dir;
			const problem = this.problem();
			if (problem) throw new Error(problem);
			rootIsNew = !existsSync(root);
			mkdirSync(root, { recursive: true });
			ignoreRuntimeDir(root);
			// Never reuse a directory: a second update in the same second
			// must not overwrite the copies the first one saved.
			for (let n = 2; ; n++) {
				try {
					mkdirSync(dir);
					break;
				} catch (e) {
					if (e.code !== "EEXIST" || n > 50) throw e;
					dir = join(root, `${name}-${n}`);
				}
			}
			created = true;
			return dir;
		},
		/**
		 * Take back a directory whose copies turned out to back nothing up.
		 * With `all`, also the backups/ directory when create() made it and it
		 * holds nothing else.
		 */
		discard({ all = false } = {}) {
			if (!created) return;
			try {
				rmSync(dir, { recursive: true });
				created = false;
				if (!all || !rootIsNew) return;
				if (readdirSync(root).some((name) => name !== ".gitignore")) return;
				rmSync(join(root, ".gitignore"), { force: true });
				rmdirSync(root);
			} catch {
				/* what is left is a directory for prune() */
			}
		},
		prune() {
			return created ? pruneHookBackups(root, basename(dir)) : [];
		},
	};
}

/**
 * Bring the project's hook scripts in line with the package, as one unit.
 *
 * Nothing is replaced until every previous copy is saved and every new file
 * is staged next to its target. The staged files are then moved into place
 * one by one, helper modules first, and the first move that fails stops the
 * refresh. An older hook keeps working with a newer _util.mjs but not the
 * other way round, so whatever part of that sequence was moved is a set that
 * loads; the result says which files were replaced and which were not. Hook
 * files the package does not ship are never touched.
 *
 * A set stamped by a newer badi is left alone unless `force` is given. A
 * refresh that completed, and a set that already matches, record this badi in
 * the stamp.
 *
 * @param {object} opts
 * @param {string} opts.src  the package's .claude/ directory
 * @param {string} opts.destClaude  the project's .claude/ directory
 * @param {(relativePath: string) => boolean} opts.isShipped
 * @param {boolean} [opts.dryRun]  report only, change nothing
 * @param {boolean} [opts.force]  replace a set that a newer badi wrote
 * @param {Date} [opts.now]  clock for the backup directory name (tests)
 * @param {object} [opts.backup]  a hookBackup() that the caller also uses for
 *   other files of the same update
 * @param {string} [opts.version]  the version of this badi (tests)
 * @param {(from: string, to: string) => void} [opts.rename]  the step that
 *   moves a staged file into place (tests)
 * @returns {{unchanged: number, refreshed: {file: string, was: string}[],
 *   notReplaced: string[], backupDir: string|null, backedUp: string[],
 *   prunedBackups: string[], notes: string[], error: string|null,
 *   newerStamp: string|null, stamped: boolean}}
 *   `refreshed` lists what was (or with dryRun, would be) written; `was` is
 *   missing | differs | link. `error` says why the set could not be brought
 *   up to date; `refreshed` is then empty unless a move failed after others
 *   had succeeded, and `notReplaced` lists the files that move left behind.
 *   `newerStamp` is the version in the stamp when it is ahead of this badi.
 *   `prunedBackups` names the older backup directories that were removed.
 */
export function refreshShippedHooks({
	src,
	destClaude,
	isShipped,
	dryRun = false,
	force = false,
	now = new Date(),
	backup = hookBackup(destClaude, now),
	version = VERSION,
	rename = renameSync,
}) {
	const all = compareShippedHooks(src, destClaude, isShipped);
	const stale = all.filter((h) => h.state !== "current");
	const out = {
		unchanged: all.length - stale.length,
		refreshed: [],
		notReplaced: [],
		backupDir: null,
		backedUp: [],
		prunedBackups: [],
		notes: [],
		error: null,
		newerStamp: null,
		stamped: false,
	};
	const recordStamp = (overwrite) => {
		const r = recordHooksStamp({ src, destClaude, version, overwrite });
		out.stamped = r.written;
		if (r.problem) {
			out.notes.push(
				`could not record the hook version in .claude/hooks/${HOOKS_STAMP_FILE} (${r.problem})`,
			);
		}
	};
	if (stale.length === 0) {
		// A project installed before stamps existed gets one here.
		if (all.length > 0 && !dryRun) recordStamp(false);
		return out;
	}

	const blocked = stale.find((h) => h.state === "blocked");
	if (blocked) {
		out.error = `${blocked.at ?? `.claude/${blocked.file}`} ${blocked.reason}`;
		return out;
	}

	const stamp = readHooksStamp(destClaude);
	if (stamp && semverGt(stamp, version)) {
		out.newerStamp = stamp;
		if (!force) {
			out.error = `the hook scripts in this project come from badi ${stamp}, this is badi ${version}: upgrade badi, or pass --force to install the older set`;
			return out;
		}
		out.notes.push(
			`--force: the hook scripts of badi ${stamp} are replaced by the older set of badi ${version}`,
		);
	}

	const toBackUp = stale.filter((h) => h.state === "differs");
	if (toBackUp.length > 0) {
		const problem = backup.problem();
		if (problem) {
			out.error = problem;
			return out;
		}
	}

	const report = () => {
		out.backupDir = toBackUp.length > 0 ? backup.dir : null;
		out.backedUp = toBackUp.map((h) => h.file);
		for (const h of stale) {
			if (h.state !== "link" || out.notReplaced.includes(h.file)) continue;
			out.notes.push(
				`.claude/${h.file}: a symbolic link (to ${h.linkTarget}) is replaced by a regular file; nothing is read from or written to the link target`,
			);
		}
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
	// A directory that already holds other files of this update stays.
	const ownBackup = !backup.created;
	let backupWritten = false;
	try {
		if (toBackUp.length > 0) {
			const backupDir = backup.create();
			backupWritten = true;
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
		// No script was touched, so the copies just made back nothing up.
		if (backupWritten && ownBackup) backup.discard();
		out.error = e.message;
		return out;
	}

	// Helpers first; the sort is stable, so the rest keeps its name order.
	const isHelper = (h) => Number(basename(h.file).startsWith("_"));
	let failure = null;
	for (const s of [...staged].sort((a, b) => isHelper(b) - isHelper(a))) {
		if (failure) {
			out.notReplaced.push(s.file);
			continue;
		}
		try {
			replaceFile(s.tmp, s.dest, { rename, previous: s.previous });
			out.refreshed.push({ file: s.file, was: s.state });
		} catch (e) {
			failure = `.claude/${s.file} (${e.code || e.message})`;
			out.notReplaced.push(s.file);
		}
	}
	unstage();
	out.refreshed.sort((a, b) => a.file.localeCompare(b.file));
	out.notReplaced.sort();
	report();
	if (failure) {
		const list = (files) => files.map((f) => `.claude/${f}`).join(", ");
		const outcome =
			out.refreshed.length === 0
				? "no hook script was replaced"
				: `replaced before that: ${list(out.refreshed.map((r) => r.file))}; not replaced: ${list(out.notReplaced)}`;
		out.error = `could not replace ${failure}; ${outcome}`;
	} else {
		recordStamp(true);
	}
	if (backupWritten) out.prunedBackups = backup.prune();
	return out;
}

/**
 * The hook half of `update` for a harness that installs .claude/hooks: refresh
 * the shipped set and fold the outcome into the copy result as `result.hooks`.
 */
export function updateHookScripts(
	result,
	{ src, destClaude, isShipped, force = false, dryRun = false, backup },
) {
	const hooks = refreshShippedHooks({
		src,
		destClaude,
		isShipped,
		force,
		dryRun,
		backup,
	});
	result.hooks = hooks;
	result.copied += hooks.refreshed.length;
	// With --force `skipped` counts user files; an unchanged hook is not one.
	if (!force) result.skipped += hooks.unchanged;
	return result;
}

/**
 * Doctor check shared by the harnesses that install .claude/hooks.
 *
 * @param {string} src  the package's .claude/ directory
 * @param {string} destClaude  the project's .claude/ directory
 * @param {(relativePath: string) => boolean} isShipped
 * @param {{version?: string}} [opts]  the version of this badi (tests)
 * @returns {true | {detail: string[], newerBadi?: string}}  true when every
 *   shipped hook script in the project matches the package; otherwise what
 *   differs and how to fix it. `newerBadi` is the version in the stamp when
 *   the scripts come from a badi ahead of this one: the fix is then to
 *   upgrade, not to update.
 */
export function checkShippedHooks(
	src,
	destClaude,
	isShipped,
	{ version = VERSION } = {},
) {
	const all = compareShippedHooks(src, destClaude, isShipped);
	if (all.length === 0) {
		return { detail: ["the installed badi package holds no hook scripts"] };
	}
	const stale = all.filter((h) => h.state !== "current");
	if (stale.length === 0) return true;
	const KIND = { differs: "differ", missing: "missing", link: "symbolic link" };
	const lines = new Map();
	for (const h of stale) {
		// A directory problem is one finding, however many scripts sit below.
		if (h.at) {
			lines.set(`${h.at} ${h.reason}`, null);
			continue;
		}
		const kind = KIND[h.state] ?? h.reason;
		lines.set(kind, [...(lines.get(kind) ?? []), h.file]);
	}
	const detail = [...lines].map(([kind, files]) =>
		files ? `${kind}: ${files.join(", ")}` : kind,
	);
	if (stale.some((h) => h.state === "blocked")) {
		detail.push(
			"badi update stops at an entry it cannot replace: clear that by hand first",
		);
	}
	// Without the stamp "differ" cannot tell an old set from a newer one, and
	// `badi update` would be the wrong advice for the second.
	// Behind a linked directory the stamp is someone else's.
	const stamp = stale.some((h) => h.at) ? null : readHooksStamp(destClaude);
	if (stamp && semverGt(stamp, version)) {
		detail.push(
			`the hook scripts in this project come from badi ${stamp}, which is newer than this badi (${version})`,
			`fix: upgrade badi to ${stamp} or later  (npm install -g @fatihkan/badi)`,
		);
		return { detail, newerBadi: stamp };
	}
	// A set from a newer badi that left no stamp looks the same as an old
	// one, so the fix names the version it would install.
	detail.push(
		`fix: badi update  (installs the hook scripts of badi ${version})`,
		"     previous copies go to .claude/backups/hooks-before-update-<date>-<time>/ and are kept until five newer hook backups exist",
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

/**
 * `text` with every occurrence of the given secret values replaced by
 * "[hidden]", for an error text or a server's answer that may repeat a
 * credential it was given. A value of several words ("Bearer abc...") is also
 * looked for word by word. Shorter pieces than four characters (eight for a
 * word) are no secret, and replacing them would garble the text.
 *
 * Each piece is found unchanged, escaped as in JSON output (printableJson) and
 * percent-encoded as encodeURIComponent does it; not in any other encoding.
 */
export function hideValues(text, values) {
	const needles = new Set();
	const add = (piece) => {
		needles.add(piece).add(printable(piece).slice(1, -1));
		try {
			needles.add(encodeURIComponent(piece));
		} catch {
			// half of a surrogate pair: it has no such form
		}
	};
	for (const value of values) {
		if (value.length >= 4) add(value);
		for (const word of value.split(/\s+/)) {
			if (word.length >= 8) add(word);
		}
	}
	// The longest first: a short one can be a part of it.
	return [...needles]
		.sort((a, b) => b.length - a.length)
		.reduce((out, v) => out.replaceAll(v, "[hidden]"), String(text));
}
