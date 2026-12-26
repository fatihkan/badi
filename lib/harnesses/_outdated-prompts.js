// The slash commands and agents in a project that are not the ones this badi
// ships. A plain update keeps them, because they may hold the user's own edits,
// so an existing project does not get a changed prompt (one that asks first,
// say) unless somebody is told that it is there.

import { readFileSync } from "node:fs";
import { ProjectFsError, readProjectText } from "../project-fs.js";
import { entryAt } from "./_single-file.js";

const sameText = (a, b) =>
	a.replaceAll("\r\n", "\n") === b.replaceAll("\r\n", "\n");

/**
 * @param {string} target  the project directory
 * @param {{kind: "commands"|"agents", name: string, rel: string,
 *   text?: string, from?: string}[]} files  every copy an install would write:
 *   `rel` in the project, and its content or the package file that holds it
 * @returns {{commands: number, agents: number}}  how many differ; a command is
 *   counted once, however many copies of it there are. Missing files and links
 *   are not counted: --force does not replace a link
 */
export function countOutdatedPrompts(target, files) {
	const names = { commands: new Set(), agents: new Set() };
	for (const { kind, name, rel, text, from } of files) {
		try {
			if (entryAt(target, rel) !== "file") continue;
			const shipped = text ?? readFileSync(from, "utf-8");
			const present = readProjectText(target, rel);
			// Null when it was removed since the line above.
			if (present !== null && !sameText(present, shipped)) {
				names[kind].add(name);
			}
		} catch (e) {
			// Behind a linked directory, or too large to be ours.
			if (!(e instanceof ProjectFsError)) throw e;
		}
	}
	return { commands: names.commands.size, agents: names.agents.size };
}

const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** "3 slash commands and 1 agent", or null when all are current. */
export function outdatedPrompts({ commands = 0, agents = 0 } = {}) {
	const parts = [
		...(commands > 0 ? [count(commands, "slash command")] : []),
		...(agents > 0 ? [count(agents, "agent")] : []),
	];
	return parts.length > 0 ? parts.join(" and ") : null;
}
