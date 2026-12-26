// Two small additions to project-fs.js for the command modules.

import { writeFileSync } from "node:fs";
import {
	ProjectFsError,
	projectEntry,
	toProjectRel,
	writeProjectFile,
} from "./project-fs.js";

/**
 * projectEntry(), except that a symbolic link at the name is an error too.
 * writeProjectFile() would replace such a link with a regular file. A command
 * that edits or creates a file the user knows by name says so instead: the
 * link may be theirs, and swapping it silently would lose it.
 */
export function plainEntry(root, rel) {
	const entry = projectEntry(root, rel);
	if (entry === "link") {
		throw new ProjectFsError(
			"LINK",
			rel,
			"is a symbolic link; badi does not follow links inside a project",
		);
	}
	return entry;
}

/**
 * `path` as a project path, or null when it lies outside. For a path the user
 * typed: outside the project it is their explicit choice, inside it the
 * repository decides what sits there.
 */
export function insideProject(root, path) {
	try {
		return toProjectRel(root, path);
	} catch (e) {
		if (e?.code === "OUTSIDE") return null;
		throw e;
	}
}

/** Write a file whose path the user typed (see insideProject). */
export function writeUserPath(root, path, data) {
	const rel = insideProject(root, path);
	if (rel === null) {
		writeFileSync(path, data);
		return;
	}
	plainEntry(root, rel);
	writeProjectFile(root, rel, data);
}
