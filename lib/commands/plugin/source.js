// What a `badi plugin install` argument means.

export const ACCEPTED_SOURCES = [
	"npm package:    name, @scope/name, name@1.2.0",
	"GitHub:         owner/repo, github:owner/repo, https://github.com/owner/repo",
	"git repository: any URL or path that ends in .git, git+https://..., git+ssh://..., ssh://...",
];

// A registry name with an optional version, range or tag. No ":" and no "/"
// after the "@": npm reads those as an alias, a URL, a path or a git source.
const REGISTRY =
	/^(?:@[a-z0-9~_-][a-z0-9._~-]*\/)?[a-z0-9~_-][a-z0-9._~-]*(?:@[a-z0-9^~<>=*][a-z0-9._^~<>=*+| -]*)?$/i;
// npm takes a name like this for a file.
const ARCHIVE = /\.(?:tgz|tar\.gz|tar)$/i;
const GITHUB_SHORT = /^(?:github:)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)$/i;

function isGitHubUrl(source) {
	try {
		const { hostname } = new URL(source);
		return hostname === "github.com" || hostname.endsWith(".github.com");
	} catch {
		return false; // not a URL
	}
}

/**
 * { type: "git", url } for git clone, { type: "npm", spec } for the registry,
 * or null for anything else. npm never gets to interpret a source: given a
 * local path or a git source, it would build it, and run its scripts.
 */
export function parseSource(source) {
	const url = source.replace(/^git\+(?=[a-z]+:\/\/)/, "");
	if (url.endsWith(".git")) return { type: "git", url };
	// "#ref" is npm's notation. git clone would take it for part of the name.
	if (url.includes("#")) return null;
	if (url !== source || isGitHubUrl(url) || /^(?:ssh|git):\/\//.test(url)) {
		return { type: "git", url };
	}
	const short = source.match(GITHUB_SHORT);
	if (short) return { type: "git", url: `https://github.com/${short[1]}.git` };
	if (REGISTRY.test(source) && !ARCHIVE.test(source)) {
		return { type: "npm", spec: source };
	}
	return null;
}
