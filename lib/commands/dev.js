import { execFileSync, execSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { extname, isAbsolute, join, posix } from "node:path";
import {
	auditTarget,
	commandAvailable,
	prepareAuditDir,
} from "../../.claude/hooks/_util.mjs";
import { chalk, showBanner } from "../cli.js";
import { hideValues, semverGt } from "../helpers.js";
import {
	listProjectDir,
	projectDir,
	projectEntry,
	readProjectText,
} from "../project-fs.js";
import {
	printableJson,
	printableLines,
	printableMessage,
} from "../watchers/printable.js";

// ─── badi dev deps ───
//
// `outdated` does not run in the project. There a package manager executes or
// obeys what the repository ships: yarn runs the script .yarnrc names, pnpm
// loads .pnpmfile.cjs, and an .npmrc line picks the host that is asked and can
// put environment variables into the request. So it runs in the same isolated
// directory as the dependency audit (prepareAuditDir in the hooks' _util.mjs):
// the lockfile and reduced manifests, no project configuration. A project whose
// configuration sets another default registry is not checked at all.
//
// Nothing is installed in that directory, so what "current" means comes from
// the lockfile.

const OUTDATED_TIMEOUT_MS = 60_000;

// Both end up in terminal output, and a name also in the arguments of the
// package manager.
const PACKAGE_NAME = /^(?:@[a-z0-9~_][\w.~-]*\/)?[a-z0-9~_][\w.~-]*$/i;
const PLAIN_VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][\w.+-]{1,80})?$/;

function outdatedEnv(manager) {
	const env = {
		...process.env,
		// The same settings as the audit's: no yarn-path script, no
		// packageManager field from a parent directory, no pnpmfile.
		YARN_IGNORE_PATH: "1",
		COREPACK_ENABLE_PROJECT_SPEC: "0",
	};
	if (manager === "pnpm") env.npm_config_ignore_pnpmfile = "true";
	return env;
}

/**
 * Standard output of `<manager> outdated --json` in `dir`. A non-zero exit is
 * normal (it means there are updates), so the output decides; one without any
 * output is not. Throws when the manager gave no output, could not be run or
 * was stopped.
 */
function runOutdated(manager, dir) {
	const env = outdatedEnv(manager);
	// A shell, because the managers are .cmd files on Windows. Every argument
	// is a constant.
	const run = (args) =>
		execSync(`${manager} ${args}`, {
			cwd: dir,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: OUTDATED_TIMEOUT_MS,
			maxBuffer: 64 * 1024 * 1024,
			env,
		});
	let args = "outdated --json";
	if (manager === "npm") {
		// --prefix keeps npm from looking for a project in the parents, but the
		// global npmrc (an administrator's registry or proxy) is found through
		// the prefix, so its place is asked for first.
		const path = run(
			"config get globalconfig --no-workspaces --no-json",
		).trim();
		if (!isAbsolute(path)) throw new Error("npm gave no global config path");
		env.npm_config_globalconfig = path;
		args += " --prefix .";
	}
	try {
		return run(args);
	} catch (e) {
		const stdout = String(e?.stdout ?? "");
		if (e?.code || e?.signal || !stdout.trim()) throw e;
		return stdout;
	}
}

/**
 * How to look up the version package-lock.json holds for a dependency:
 * (name, dependent) -> version or undefined. `dependent` is the name of the
 * package that asks for it, the root or a workspace.
 */
function npmLockedVersions(dir) {
	let lock = {};
	try {
		lock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf-8"));
	} catch {
		/* no versions: everything is listed for manual review */
	}
	const packages = lock?.packages ?? {};
	const workspaces = new Map();
	for (const [path, pkg] of Object.entries(packages)) {
		if (!path || /(?:^|\/)node_modules\//.test(path)) continue;
		workspaces.set(pkg?.name ?? posix.basename(path), path);
	}
	return (name, dependent) => {
		const at = workspaces.get(dependent);
		return (
			(at && packages[`${at}/node_modules/${name}`]?.version) ||
			packages[`node_modules/${name}`]?.version ||
			lock?.dependencies?.[name]?.version
		);
	};
}

/**
 * [{ name, cur, latest }] from the output, or null when it is not a report.
 * `cur` is "?" when the version is not known.
 */
function parseOutdated(manager, stdout, dir) {
	const found = [];
	const text = stdout.trim();
	try {
		if (manager === "yarn") {
			// JSON lines. An up-to-date project prints no table at all.
			for (const line of text.split("\n")) {
				if (!line.trim()) continue;
				const { type, data } = JSON.parse(line);
				if (type === "error") return null;
				if (type !== "table") continue;
				const at = (title) => data.head.indexOf(title);
				for (const row of data.body) {
					found.push({
						name: row[at("Package")],
						cur: row[at("Current")],
						latest: row[at("Latest")],
					});
				}
			}
		} else {
			const parsed = JSON.parse(text || "{}");
			if (!parsed || typeof parsed !== "object" || parsed.error) return null;
			const locked = manager === "npm" ? npmLockedVersions(dir) : null;
			for (const [name, value] of Object.entries(parsed)) {
				// npm lists one entry per package that depends on it.
				for (const info of [value].flat()) {
					found.push({
						name,
						// pnpm calls the version in the lockfile "wanted".
						cur: locked
							? locked(name, info?.dependent)
							: (info?.current ?? info?.wanted),
						latest: info?.latest,
					});
				}
			}
		}
	} catch {
		return null;
	}
	const seen = new Set();
	return found
		.filter((p) => PACKAGE_NAME.test(p.name) && PLAIN_VERSION.test(p.latest))
		.map((p) => ({ ...p, cur: PLAIN_VERSION.test(p.cur) ? p.cur : "?" }))
		.filter((p) => {
			const key = `${p.name}@${p.cur}`;
			if (seen.has(key)) return false;
			seen.add(key);
			// Without node_modules npm and pnpm list current packages too.
			return p.cur === "?" || semverGt(p.latest, p.cur);
		});
}

/** { packages } or { status: "skipped" | "failed", reason }. */
function checkOutdated(root, { manager, reason }) {
	if (reason) return { status: "skipped", reason };
	const prep = prepareAuditDir(root, manager);
	if (prep.status !== "ready") {
		return {
			status: prep.status,
			// Worded for the audit, which shares the preparation.
			reason: prep.reason
				.replace("isolated audit", "isolated check")
				.replace(`run \`${manager} audit\``, `run \`${manager} outdated\``)
				.replace("; run `yarn npm audit` in the project yourself", ""),
		};
	}
	try {
		if (!commandAvailable(manager)) {
			return { status: "failed", reason: `${manager} was not found on PATH` };
		}
		const packages = parseOutdated(
			manager,
			runOutdated(manager, prep.dir),
			prep.dir,
		);
		return packages
			? { packages, note: prep.reason }
			: { status: "failed", reason: `${manager} outdated gave no report` };
	} catch (e) {
		const why =
			e?.code === "ETIMEDOUT"
				? "timed out"
				: `gave no report (${e?.code || e?.signal || `exit ${e?.status ?? "?"}`})`;
		return { status: "failed", reason: `${manager} outdated ${why}` };
	} finally {
		rmSync(prep.dir, { recursive: true, force: true });
	}
}

function applyPatchUpdates(manager, names) {
	console.log("");
	// yarn classic has no "update"; it would look for a script of that name.
	const verb = manager === "yarn" ? "upgrade" : "update";
	console.log(
		chalk.yellow(
			`Running ${manager} ${verb} in this project: it executes the project's package manager with the project's configuration (registry, plugins, install scripts).`,
		),
	);
	try {
		execFileSync(manager, [verb, ...names], { stdio: "inherit" });
		console.log(chalk.green("Patch updates applied."));
	} catch (e) {
		console.error(chalk.red(`Error: ${e.message}`));
		process.exitCode = 1;
	}
}

function devDeps(args) {
	showBanner();
	console.log(chalk.bold("Dependency Update Analysis"));
	console.log("");

	const root = process.cwd();
	const target = auditTarget(root);
	if (!target) {
		console.error(
			chalk.red(
				existsSync("package.json")
					? "No lockfile found (package-lock.json, yarn.lock or pnpm-lock.yaml). The analysis reads versions from it: run an install first."
					: "Package manager not found (npm/yarn/pnpm)",
			),
		);
		process.exit(1);
	}

	const { manager, lockName } = target;
	console.log(
		chalk.dim(`Package manager: ${manager} (versions from ${lockName})`),
	);
	console.log("");

	const result = checkOutdated(root, target);
	if (!result.packages) {
		console.log(chalk.yellow(`not run: ${result.reason}`));
		if (args.includes("--apply-patch")) {
			console.log(chalk.yellow("No updates were applied."));
		}
		// Like `badi security baseline`: a check that should have worked and
		// did not is a failure, one that is ruled out by design is not.
		if (result.status === "failed") process.exitCode = 1;
		return;
	}
	if (result.note) console.log(chalk.yellow(`Partial check: ${result.note}`));
	if (result.packages.length === 0) {
		console.log(
			result.note
				? "No updates found in the part that was checked."
				: chalk.bold.green("All dependencies up to date!"),
		);
		return;
	}

	const patch = [];
	const minor = [];
	const major = [];
	for (const p of result.packages) {
		const [cMaj, cMin] = p.cur.split(".").map(Number);
		const [lMaj, lMin] = p.latest.split(".").map(Number);
		// An unknown current version compares as neither, so it lands here.
		if (lMaj !== cMaj) major.push(p);
		else if (lMin !== cMin) minor.push(p);
		else patch.push(p);
	}

	console.log(chalk.bold(`Total updatable: ${result.packages.length}`));
	const print = (list, title, color) => {
		if (list.length === 0) return;
		console.log("");
		console.log(title);
		for (const p of list)
			console.log(
				`  ${chalk.cyan(p.name.padEnd(30))} ${chalk.dim(p.cur)} -> ${color(p.latest)}`,
			);
	};
	print(
		patch,
		chalk.bold.green(`Patch (${patch.length}) — safe, can be automated:`),
		chalk.green,
	);
	print(
		minor,
		chalk.bold.yellow(`Minor (${minor.length}) — careful, testing needed:`),
		chalk.yellow,
	);
	print(
		major,
		chalk.bold.red(
			`Major (${major.length}) — breaking change likely, manual review:`,
		),
		chalk.red,
	);

	console.log("");
	console.log(chalk.bold("Recommended commands:"));
	console.log(
		chalk.dim(
			`  ${`${manager} ${manager === "yarn" ? "upgrade" : "update"}`.padEnd(31)} # patch + minor (lock file limits)`,
		),
	);
	console.log(
		chalk.dim(
			`  ${`${manager} ${manager === "npm" ? "install" : "add"} [package]@latest`.padEnd(31)} # single major`,
		),
	);
	console.log(
		chalk.dim(
			"  npx npm-check-updates -u        # update all majors (careful)",
		),
	);

	if (args.includes("--apply-patch") && patch.length > 0) {
		applyPatchUpdates(manager, [...new Set(patch.map((p) => p.name))]);
	}
}

// ─── badi dev bundle ───

function devBundle() {
	showBanner();
	console.log(chalk.bold("Bundle Size Analysis"));
	console.log("");

	// Framework detection
	const cwd = process.cwd();
	const pkg = JSON.parse(readProjectText(cwd, "package.json") ?? "null");
	if (!pkg) {
		console.error(chalk.red("package.json not found"));
		process.exit(1);
	}

	const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
	const hasVite = !!deps.vite;
	const hasWebpack = !!deps.webpack;
	const hasNext = !!deps.next;
	const hasExpo = !!deps.expo;

	console.log(chalk.bold("Detected Framework:"));
	if (hasNext) console.log(`  ${chalk.cyan("Next.js")}`);
	if (hasVite) console.log(`  ${chalk.cyan("Vite")}`);
	if (hasWebpack) console.log(`  ${chalk.cyan("Webpack")}`);
	if (hasExpo) console.log(`  ${chalk.cyan("Expo")}`);
	if (!hasNext && !hasVite && !hasWebpack && !hasExpo) {
		console.log(chalk.yellow("  Not detected — check package.json"));
	}

	// Build output detection
	const outDirs = ["dist", "build", ".next/static", "out", "web-build"];
	const found = outDirs.find((d) => {
		const entry = projectEntry(cwd, d);
		// Throws, naming the link. Something else (a script called "build") is
		// no output.
		return entry === "dir" || (entry === "link" && projectDir(cwd, d));
	});

	console.log("");
	if (found) {
		console.log(chalk.bold("Build Output:"));
		console.log(`  Directory: ${chalk.cyan(found)}`);

		// Regular files only: a link in there is not followed.
		let bytes = 0;
		const files = [];
		function collect(dir) {
			for (const { name, type } of listProjectDir(cwd, dir) ?? []) {
				const rel = `${dir}/${name}`;
				if (type === "dir") collect(rel);
				if (type !== "file") continue;
				const size = lstatSync(rel, { throwIfNoEntry: false })?.size ?? 0;
				bytes += size;
				if ([".js", ".mjs", ".css"].includes(extname(name))) {
					files.push({ path: rel, size });
				}
			}
		}
		collect(found);
		console.log(
			`  Total: ${chalk.cyan(`${(bytes / (1024 * 1024)).toFixed(2)} MB`)}`,
		);

		// Largest JS/CSS files
		files.sort((a, b) => b.size - a.size);

		console.log("");
		console.log(chalk.bold("Largest 10 Assets:"));
		for (const f of files.slice(0, 10)) {
			const kb = (f.size / 1024).toFixed(1);
			const color =
				f.size > 500000
					? chalk.red
					: f.size > 200000
						? chalk.yellow
						: chalk.green;
			console.log(
				`  ${color(`${kb.padStart(8)} KB`)}  ${chalk.dim(printableMessage(f.path))}`,
			);
		}

		console.log("");
		console.log(chalk.bold("Recommended Tools:"));
		if (hasWebpack)
			console.log(chalk.dim("  npx webpack-bundle-analyzer [stats.json]"));
		if (hasVite) console.log(chalk.dim("  npx vite-bundle-visualizer"));
		if (hasNext) console.log(chalk.dim("  npx @next/bundle-analyzer"));
	} else {
		console.log(chalk.yellow("Build output not found. Build first:"));
		console.log(chalk.dim("  npm run build"));
	}

	// Heavy dependencies
	const heavyDeps = [
		["moment", "date-fns (10x smaller)"],
		["lodash", "lodash-es + tree-shaking"],
		["rxjs", "native Promise (most cases)"],
		["axios", "native fetch"],
		["jquery", "native DOM / modern framework"],
	];
	console.log("");
	console.log(chalk.bold("Heavy Dependencies With Alternatives:"));
	let foundHeavy = false;
	for (const [heavy, alt] of heavyDeps) {
		if (deps[heavy]) {
			console.log(`  ${chalk.yellow("!!")} ${heavy} -> ${chalk.dim(alt)}`);
			foundHeavy = true;
		}
	}
	if (!foundHeavy) console.log(chalk.green("  No known heavy dependencies."));
}

// ─── badi dev docker-lint ───

function devDockerLint() {
	showBanner();
	console.log(chalk.bold("Dockerfile Lint"));
	console.log("");

	const cwd = process.cwd();
	const content =
		readProjectText(cwd, "Dockerfile") ?? readProjectText(cwd, "dockerfile");
	if (content === null) {
		console.error(chalk.red("Dockerfile not found"));
		process.exit(1);
	}

	const lines = content.split("\n");
	let issues = 0;

	function warn(n, msg) {
		console.log(`  ${chalk.yellow("!!")} Line ${n}: ${msg}`);
		issues++;
	}
	function err(n, msg) {
		console.log(`  ${chalk.red("XX")} Line ${n}: ${msg}`);
		issues++;
	}

	let hasUser = false;
	let hasHealthcheck = false;
	let fromLine = null;

	lines.forEach((line, i) => {
		const n = i + 1;
		const trimmed = line.trim();
		if (trimmed.startsWith("#") || !trimmed) return;

		const upper = trimmed.toUpperCase();

		// FROM
		if (upper.startsWith("FROM ")) {
			fromLine = n;
			if (/:latest/.test(trimmed) || !/:/.test(trimmed.split(" ")[1] || "")) {
				warn(
					n,
					"FROM ... :latest or untagged — pin the version (security + reproducibility)",
				);
			}
		}
		// USER
		if (upper.startsWith("USER ")) hasUser = true;

		// HEALTHCHECK
		if (upper.startsWith("HEALTHCHECK ")) hasHealthcheck = true;

		// RUN apt-get install without --no-install-recommends
		if (
			/^RUN .*apt-get install/i.test(trimmed) &&
			!/--no-install-recommends/.test(trimmed)
		) {
			warn(n, "use --no-install-recommends with apt-get install (size)");
		}
		// RUN update + install in separate layers
		if (/^RUN apt-get update/i.test(trimmed) && !/&&/.test(trimmed)) {
			warn(
				n,
				"combine apt-get update and install in the same RUN (cache busting)",
			);
		}
		// COPY instead of ADD
		if (/^ADD /i.test(trimmed) && !/\.tar/.test(trimmed)) {
			warn(n, "use COPY instead of ADD (more explicit)");
		}
		// sudo for root
		if (/sudo/.test(trimmed)) {
			warn(n, "sudo is meaningless inside a container, remove it");
		}
		// chmod 777
		if (/chmod\s+777/.test(trimmed)) {
			err(n, "chmod 777 is overly permissive — 755 or stricter");
		}
		// Expose < 1024 (root priv)
		if (/^EXPOSE\s+\d+/i.test(trimmed)) {
			const port = Number.parseInt(trimmed.split(/\s+/)[1], 10);
			if (port < 1024)
				warn(
					n,
					`EXPOSE ${port} — below 1024 requires root, use a higher port if possible`,
				);
		}
	});

	// Global checks
	if (!hasUser) warn(0, "No USER directive — running as root (security risk)");
	if (!hasHealthcheck)
		warn(
			0,
			"No HEALTHCHECK defined — consider adding one for orchestration health checks",
		);
	if (!fromLine) err(0, "FROM directive not found");

	// .dockerignore check
	if (!existsSync(".dockerignore")) {
		warn(0, "No .dockerignore file — build context may be bloated");
	}

	console.log("");
	if (issues === 0) {
		console.log(chalk.bold.green("Dockerfile clean!"));
	} else {
		console.log(chalk.bold.yellow(`${issues} issues detected.`));
		console.log(
			chalk.dim("Detailed analysis: hadolint (brew install hadolint)"),
		);
	}
}

// ─── badi dev env-check ───

function devEnvCheck() {
	showBanner();
	console.log(chalk.bold(".env Validation"));
	console.log("");

	const examples = [".env.example", ".env.template", ".env.sample"];
	const cwd = process.cwd();
	// Variable names and placeholder values are printed, so a link at one of
	// these names is refused when it is read below.
	const exampleFile = examples.find((f) => projectEntry(cwd, f));
	const envFile = projectEntry(cwd, ".env") ? ".env" : null;

	if (!exampleFile) {
		console.error(chalk.red("No .env.example/.env.template/.env.sample found"));
		process.exit(1);
	}

	console.log(chalk.dim(`Reference: ${exampleFile}`));
	if (envFile) console.log(chalk.dim(`Active:    ${envFile}`));
	console.log("");

	function parseEnv(path) {
		const vars = new Map();
		const content = readProjectText(cwd, path) ?? "";
		for (const line of content.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eq = trimmed.indexOf("=");
			if (eq < 0) continue;
			const key = trimmed.substring(0, eq).trim();
			const value = trimmed.substring(eq + 1).trim();
			vars.set(key, value);
		}
		return vars;
	}

	const expected = parseEnv(exampleFile);
	const actual = envFile ? parseEnv(envFile) : new Map();

	let issues = 0;

	// Missing keys
	const missing = [];
	for (const key of expected.keys()) {
		if (!actual.has(key)) missing.push(key);
	}
	if (missing.length > 0) {
		console.log(chalk.bold.red(`Missing (${missing.length}):`));
		for (const k of missing)
			console.log(`  ${chalk.red("XX")} ${printableMessage(k)}`);
		issues += missing.length;
	}

	// Extra keys (in env but not in example)
	const extra = [];
	for (const key of actual.keys()) {
		if (!expected.has(key)) extra.push(key);
	}
	if (extra.length > 0) {
		console.log("");
		console.log(
			chalk.bold.yellow(`Extra (${extra.length}) — add to .env.example:`),
		);
		for (const k of extra)
			console.log(`  ${chalk.yellow("!!")} ${printableMessage(k)}`);
	}

	// Empty value
	const empty = [];
	for (const [k, v] of actual) {
		if (!v || v === '""' || v === "''") empty.push(k);
	}
	if (empty.length > 0) {
		console.log("");
		console.log(chalk.bold.yellow(`Empty value (${empty.length}):`));
		for (const k of empty)
			console.log(`  ${chalk.yellow("??")} ${printableMessage(k)}`);
	}

	// Placeholder value (your_key, xxx, changeme)
	const placeholders = [];
	for (const [k, v] of actual) {
		if (
			/^(your[_-]?\w+|xxx|changeme|todo|tbd|placeholder|<.*>)$/i.test(
				v.replace(/['"]/g, ""),
			)
		) {
			placeholders.push({ k, v });
		}
	}
	if (placeholders.length > 0) {
		console.log("");
		console.log(
			chalk.bold.red(
				`Placeholder value (${placeholders.length}) — not updated:`,
			),
		);
		for (const { k, v } of placeholders)
			console.log(
				`  ${chalk.red("XX")} ${printableMessage(k)}=${chalk.dim(printableMessage(v))}`,
			);
		issues += placeholders.length;
	}

	// .gitignore check
	const gi = readProjectText(cwd, ".gitignore") ?? "";
	if (envFile && !gi.includes(".env")) {
		console.log("");
		console.log(chalk.red("XX .env file is NOT in .gitignore — URGENT!"));
		issues++;
	}

	console.log("");
	if (issues === 0) {
		console.log(chalk.bold.green(".env validation clean!"));
	} else {
		console.log(chalk.bold.yellow(`${issues} issues detected.`));
	}
}

// ─── badi dev api-test ───

const HIDDEN = "[hidden]";
const PLAIN_HEADERS = new Set([
	"accept",
	"accept-encoding",
	"accept-language",
	"cache-control",
	"content-type",
	"if-modified-since",
	"if-none-match",
	"origin",
	"user-agent",
]);

// The output ends up in the terminal and in session transcripts, so a request
// header is shown with its value only when its name is known to carry no
// credential.
function headerForDisplay(name, value) {
	return PLAIN_HEADERS.has(name.toLowerCase()) ? value : HIDDEN;
}

/**
 * The user name and password typed into a URL, the part before the "@" of the
 * host, or "". In text that is no URL it is everything up to the last "@".
 */
function urlCredentials(url) {
	const typed = URL.canParse(url)
		? url.match(/^[^:]*:[\\/\s]*([^\\/?#]*)@/)
		: url.match(/^(?:[^:@]*:[\\/]+)?([\s\S]*)@/);
	return typed?.[1] ?? "";
}

/** The password in it, as typed and decoded. */
function urlPasswords(credentials) {
	const password = credentials.slice(credentials.indexOf(":") + 1);
	if (password === credentials || password.length < 4) return [];
	try {
		return [password, decodeURIComponent(password)];
	} catch {
		return [password];
	}
}

// What a request header cannot carry: fetch would refuse it with an error text
// that quotes the value.
const NOT_IN_A_HEADER = /[^\t\x20-\x7e\x80-\xff]/;

async function devApiTest(args) {
	const url = args[0];
	if (!url) {
		showBanner();
		console.log(chalk.bold("API Endpoint Tester:"));
		console.log("");
		console.log(
			`  ${chalk.cyan("badi dev api-test")} [url]                    GET request`,
		);
		console.log(
			`  ${chalk.cyan("badi dev api-test")} [url] --method POST      HTTP method`,
		);
		console.log(
			`  ${chalk.cyan("badi dev api-test")} [url] --body '{}'        JSON body`,
		);
		console.log(
			`  ${chalk.cyan("badi dev api-test")} [url] --header 'K: V'    Add header`,
		);
		console.log(
			`  ${chalk.cyan("badi dev api-test")} [url] --expect 200       Expected status`,
		);
		console.log("");
		console.log(chalk.bold("Examples:"));
		console.log(`  badi dev api-test https://api.example.com/users`);
		console.log(
			`  badi dev api-test https://api.example.com/users --method POST --body '{"name":"X"}'`,
		);
		return;
	}

	let method = "GET";
	let body = null;
	const headers = {};
	let expectStatus = null;

	for (let i = 1; i < args.length; i++) {
		if (args[i] === "--method") method = args[++i];
		else if (args[i] === "--body") body = args[++i];
		else if (args[i] === "--header") {
			const h = args[++i];
			const idx = h.indexOf(":");
			if (idx > 0)
				headers[h.substring(0, idx).trim()] = h.substring(idx + 1).trim();
		} else if (args[i] === "--expect")
			expectStatus = Number.parseInt(args[++i], 10);
	}

	const credentials = urlCredentials(url);
	const hideCredentials = (text) =>
		credentials ? text.replaceAll(`${credentials}@`, `${HIDDEN}@`) : text;

	showBanner();
	console.log(
		chalk.bold(
			`API Test: ${printableMessage(`${method} ${hideCredentials(url)}`)}`,
		),
	);
	console.log("");

	for (const [k, v] of Object.entries(headers)) {
		if (!NOT_IN_A_HEADER.test(v)) continue;
		console.error(
			chalk.red(
				`Error: the value of the header "${printableMessage(k)}" contains a line break or another character that a header cannot carry. Nothing was sent.`,
			),
		);
		process.exit(1);
	}
	// A server can repeat what it was sent, in an error message for example.
	const secrets = Object.entries(headers)
		.filter(([k, v]) => headerForDisplay(k, v) === HIDDEN)
		.map(([, v]) => v)
		.concat(urlPasswords(credentials));
	const hide = (text) => hideValues(hideCredentials(String(text)), secrets);

	if (Object.keys(headers).length > 0) {
		console.log(chalk.dim("Headers:"));
		for (const [k, v] of Object.entries(headers))
			console.log(
				`  ${chalk.dim(printableMessage(`${k}: ${headerForDisplay(k, v)}`))}`,
			);
		console.log("");
	}

	const fetchOpts = { method, headers };
	if (body) {
		fetchOpts.body = body;
		fetchOpts.headers["Content-Type"] =
			fetchOpts.headers["Content-Type"] || "application/json";
	}

	const start = Date.now();
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 30000);
	fetchOpts.signal = controller.signal;

	try {
		const res = await fetch(url, fetchOpts);
		clearTimeout(timeout);
		const duration = Date.now() - start;
		const text = await res.text();
		let jsonBody = null;
		try {
			jsonBody = JSON.parse(text);
		} catch {
			/* */
		}

		// Status
		const statusColor =
			res.status < 300
				? chalk.green
				: res.status < 400
					? chalk.yellow
					: chalk.red;
		console.log(chalk.bold("Response:"));
		console.log(
			`  Status:   ${statusColor(`${res.status} ${printableMessage(hide(res.statusText))}`)}`,
		);
		console.log(`  Time:     ${chalk.cyan(`${duration}ms`)}`);
		console.log(
			`  Size:     ${chalk.cyan(`${(text.length / 1024).toFixed(2)} KB`)}`,
		);
		console.log(
			`  Content:  ${chalk.dim(printableMessage(hide(res.headers.get("content-type") || "?")))}`,
		);

		console.log("");
		console.log(chalk.bold("Headers:"));
		for (const [k, v] of res.headers.entries()) {
			// A redirect target can carry credentials of its own.
			const value =
				k === "location"
					? v.replace(/^([^:/?#]*:)?\/\/[^/?#]*@/, `$1//${HIDDEN}@`)
					: v;
			const shown = /^set-cookie/i.test(k)
				? HIDDEN
				: hide(value).substring(0, 60);
			console.log(
				`  ${chalk.dim(`${k.padEnd(25)} ${printableMessage(shown)}`)}`,
			);
		}

		console.log("");
		console.log(chalk.bold("Body:"));
		if (jsonBody) {
			console.log(hide(printableJson(jsonBody)).substring(0, 2000));
		} else {
			console.log(printableLines(hide(text).substring(0, 1000)));
		}

		// Assertions
		if (expectStatus !== null) {
			console.log("");
			if (res.status === expectStatus) {
				console.log(
					chalk.bold.green(`OK Expected status ${expectStatus} matched`),
				);
			} else {
				console.log(
					chalk.bold.red(`FAIL Expected ${expectStatus}, got ${res.status}`),
				);
				process.exit(1);
			}
		}
	} catch (e) {
		clearTimeout(timeout);
		console.error(chalk.red(`Error: ${printableLines(hide(e.message))}`));
		process.exit(1);
	}
}

// ─── Main command ───

export async function runDev(args) {
	const sub = args[0];

	if (!sub || sub === "--help" || sub === "-h") {
		showBanner();
		console.log(chalk.bold("DevOps + Code Quality:"));
		console.log("");
		console.log(
			`  ${chalk.cyan("badi dev deps")}                  Dependency update analysis`,
		);
		console.log(
			`  ${chalk.cyan("badi dev deps --apply-patch")}    Apply patch updates`,
		);
		console.log(
			chalk.dim(
				"      deps reads the lockfile in a private directory and uses none of the",
			),
		);
		console.log(
			chalk.dim(
				"      project's package-manager configuration. --apply-patch then runs the",
			),
		);
		console.log(
			chalk.dim(
				"      package manager in the project with the project's configuration, which",
			),
		);
		console.log(
			chalk.dim(
				"      can execute code from it: use it only in a project you trust.",
			),
		);
		console.log(
			`  ${chalk.cyan("badi dev bundle")}                Bundle size + framework detection`,
		);
		console.log(
			`  ${chalk.cyan("badi dev docker-lint")}           Dockerfile best practice`,
		);
		console.log(
			`  ${chalk.cyan("badi dev env-check")}             .env validation`,
		);
		console.log(
			`  ${chalk.cyan("badi dev api-test")} [url]        HTTP endpoint tester`,
		);
		console.log("");
		console.log(chalk.bold("Examples:"));
		console.log("  badi dev deps");
		console.log("  badi dev bundle");
		console.log(
			"  badi dev api-test https://api.example.com/health --expect 200",
		);
		return;
	}

	try {
		switch (sub) {
			case "deps":
				devDeps(args.slice(1));
				break;
			case "bundle":
				devBundle();
				break;
			case "docker-lint":
				devDockerLint();
				break;
			case "env-check":
				devEnvCheck();
				break;
			case "api-test":
				await devApiTest(args.slice(1));
				break;
			default:
				console.error(
					chalk.red(`Unknown dev command: ${printableMessage(sub)}`),
				);
				console.log(
					"Usage: badi dev [deps|bundle|docker-lint|env-check|api-test]",
				);
				process.exit(1);
		}
	} catch (e) {
		console.error(chalk.red(`Error: ${printableLines(e.message)}`));
		process.exit(1);
	}
}
