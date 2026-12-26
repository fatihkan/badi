import { chalk, showBanner } from "../../cli.js";
import { bumpVersion } from "../../helpers.js";
import { plainEntry } from "../../project-entry.js";
import {
	listProjectDir,
	projectEntry,
	readProjectText,
	writeProjectFile,
} from "../../project-fs.js";

function parseJson(text) {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

// Text of a version file, or null when it is absent. A link at the name or on
// the way to it throws. A plain file named "android" or "ios" is no mobile
// project, not an error.
function readVersionFile(rel) {
	try {
		return readProjectText(process.cwd(), rel);
	} catch (e) {
		if (e?.code === "NOT_A_DIRECTORY") return null;
		throw e;
	}
}

// ─── mobile version bump ───

function findIosPlist() {
	// Find the Info.plist location in iOS projects
	const cwd = process.cwd();
	const ios = plainEntry(cwd, "ios");
	if (ios !== "dir") return null;
	const candidates = ["ios/Info.plist", "ios/RunnerInfo.plist"];
	// ios/*/Info.plist
	for (const d of listProjectDir(cwd, "ios")) {
		if (d.type === "dir") candidates.push(`ios/${d.name}/Info.plist`);
	}
	return candidates.find((c) => projectEntry(cwd, c)) ?? null;
}

export function mobileVersion(args) {
	const bumpType = args[0];
	if (!bumpType || !["major", "minor", "patch"].includes(bumpType)) {
		console.error(
			chalk.red("Usage: badi mobile version bump [major|minor|patch]"),
		);
		process.exit(1);
	}

	showBanner();
	console.log(chalk.bold(`Version Bump: ${bumpType}`));
	console.log("");

	// Read everything first: a file that is refused must not leave the others
	// already bumped.
	const updates = [];
	const plistPath = findIosPlist();
	const gradlePath = "android/app/build.gradle";
	const packageText = readVersionFile("package.json");
	const plistText = plistPath ? readVersionFile(plistPath) : null;
	const gradleText = readVersionFile(gradlePath);
	const pubspecText = readVersionFile("pubspec.yaml");
	const write = (rel, text) => writeProjectFile(process.cwd(), rel, text);

	// package.json
	if (packageText !== null) {
		const pkg = parseJson(packageText);
		if (pkg?.version) {
			const oldVersion = pkg.version;
			const newVersion = bumpVersion(oldVersion, bumpType);
			pkg.version = newVersion;
			write("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
			updates.push(["package.json", oldVersion, newVersion]);
		}
	}

	// iOS Info.plist
	if (plistText !== null) {
		const content = plistText;
		const match = content.match(
			/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/,
		);
		if (match) {
			const oldVersion = match[1];
			const newVersion = bumpVersion(oldVersion, bumpType);
			const updated = content.replace(
				match[0],
				match[0].replace(oldVersion, newVersion),
			);
			write(plistPath, updated);
			updates.push([plistPath, oldVersion, newVersion]);
		}
	}

	// Android build.gradle
	if (gradleText !== null) {
		const content = gradleText;
		const match = content.match(/versionName\s+["']([^"']+)["']/);
		if (match) {
			const oldVersion = match[1];
			const newVersion = bumpVersion(oldVersion, bumpType);
			const updated = content.replace(
				match[0],
				match[0].replace(oldVersion, newVersion),
			);
			write(gradlePath, updated);
			updates.push([gradlePath, oldVersion, newVersion]);
		}
	}

	// Flutter pubspec.yaml
	if (pubspecText !== null) {
		const content = pubspecText;
		const match = content.match(/^version:\s*([\d.]+)(\+\d+)?$/m);
		if (match) {
			const oldVersion = match[1];
			const newVersion = bumpVersion(oldVersion, bumpType);
			const updated = content.replace(
				match[0],
				`version: ${newVersion}${match[2] || ""}`,
			);
			write("pubspec.yaml", updated);
			updates.push(["pubspec.yaml", oldVersion, newVersion]);
		}
	}

	if (updates.length === 0) {
		console.log(chalk.yellow("No version file found."));
		console.log(
			chalk.dim(
				"Expected package.json, Info.plist, build.gradle or pubspec.yaml.",
			),
		);
		process.exit(1);
	}

	console.log(chalk.bold("Updated Files:"));
	for (const [file, oldV, newV] of updates) {
		console.log(
			`  ${chalk.green(file.padEnd(40))} ${chalk.dim(oldV)} -> ${chalk.bold.green(newV)}`,
		);
	}
	console.log("");
	console.log(chalk.bold.green("Version bump complete!"));
}
