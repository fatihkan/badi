// Skill frontmatter schema — Badi skill bundle format.
//
// This module validates existing .claude/skills/<name>/SKILL.md files and
// produces warnings for missing fields when bundling into the badi-skills repo.
//
// Operation modes:
// - default ("warn"): missing fields are warnings, main flow continues
// - "strict": every warning escalates to an error; validate won't pass green
//
// Error messages are English — for an international audience. Badi CLI
// the output language is English and schema messages (validate output) are
// kept standard for readability.
//
// parseFrontmatter is kept inline — this file is fetched standalone via curl by
// the badi-skills CI. An external import = a broken dependency chain.
// Canonical copy: lib/frontmatter.js. Behavior must stay identical between the two
// must hold (test: tests/skill-schema.test.js parseRichFrontmatter).

function parseFrontmatter(content) {
	const lines = content.split("\n");
	if (lines[0] !== "---") return { meta: {}, body: content };
	const endIdx = lines.indexOf("---", 1);
	if (endIdx === -1) return { meta: {}, body: content };
	const meta = {};
	for (let i = 1; i < endIdx; i++) {
		const colonIdx = lines[i].indexOf(": ");
		if (colonIdx > 0) {
			meta[lines[i].substring(0, colonIdx).trim()] = lines[i]
				.substring(colonIdx + 2)
				.trim();
		}
	}
	return {
		meta,
		body: lines
			.slice(endIdx + 1)
			.join("\n")
			.trim(),
	};
}

export const KNOWN_TOOLS = [
	"Read",
	"Write",
	"Edit",
	"Bash",
	"Grep",
	"Glob",
	"Agent",
	"WebFetch",
	"WebSearch",
];

// allowed-tools is a grant: Claude Code runs the listed tools without asking.
// Without a scope, these run commands, change files or reach the network.
export const BROAD_GRANT_TOOLS = [
	"Bash",
	"PowerShell",
	"Write",
	"Edit",
	"MultiEdit",
	"NotebookEdit",
	"WebFetch",
	"WebSearch",
];

export const REQUIRED_TOP_FIELDS = [
	"name",
	"description",
	"license",
	"compatibility",
	"allowed-tools",
];

export const REQUIRED_METADATA_FIELDS = [
	"author",
	"homepage",
	"badi-version",
	"category",
];

export const KNOWN_CATEGORIES = [
	"design",
	"security",
	"content",
	"devops",
	"testing",
	"data-analytics",
	"ai-automation",
	"behavioral",
	"finance",
	"sales",
	"marketing",
	"customer-success",
	"product",
	"productivity",
	"consulting",
	"startup",
	"ecommerce",
	"email",
	"frontend",
	"mobile",
	"seo",
	"social-media",
	"development",
	"uncategorized",
];

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const URL_RE = /^https?:\/\/[^\s]+$/;
const BADI_VERSION_RE = /^[><=^~]*\s*\d+\.\d+\.\d+/;
const MIN_DESCRIPTION_LEN = 50;

function isObject(v) {
	return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Entries of an allowed-tools value: a space- or comma-separated string, or a
 * list. A scoped rule such as "Bash(git status *)" stays one entry.
 */
export function parseAllowedTools(value) {
	const items = Array.isArray(value) ? value : [value];
	return items.flatMap((item) => {
		if (typeof item !== "string") return [];
		const flow = item.trim().match(/^\[(.*)\]$/);
		return ((flow ? flow[1] : item).match(/(?:\([^)]*\)|[^\s,(])+/g) || [])
			.map((t) => t.replace(/^["']|["']$/g, ""))
			.filter(Boolean);
	});
}

/** Entries that pre-approve every use of a tool in BROAD_GRANT_TOOLS. */
export function broadToolGrants(value) {
	return parseAllowedTools(value).filter((entry) => {
		const m = entry.match(/^([^(]+)(?:\((.*)\))?$/);
		if (!m) return true; // unreadable: assume the worst
		if (m[1] === "*") return true;
		// "Bash()", "Bash(*)" and "Bash(:*)" are as wide as "Bash".
		return BROAD_GRANT_TOOLS.includes(m[1]) && /^[\s:*]*$/.test(m[2] ?? "");
	});
}

/**
 * Split SKILL.md content into frontmatter + body. parseFrontmatter
 * returns the (content-helpers) frontmatter as a simple flat object.
 * Since the schema expects nested metadata, we also want to get the frontmatter
 * as the raw YAML string.
 */
export function parseSkillFile(content) {
	const fm = parseFrontmatter(content);
	if (!fm.meta || Object.keys(fm.meta).length === 0) {
		return { meta: null, body: content, raw: "" };
	}
	// we wanted parseFrontmatter to return raw too; the helper only returns
	// flat — it has meta + body fields, so let's extract raw separately.
	// CRLF normalize (Windows git checkout autocrlf).
	const m = content.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n?/);
	const raw = m ? m[1] : "";
	return { meta: fm.meta, body: fm.body, raw };
}

/**
 * A richer frontmatter parser — for nested metadata. content-helpers's
 * parseFrontmatter extracts flat key-value pairs (it cannot parse the
 * `metadata:` block structure of security-check). This function recognizes a
 * subset of block-style YAML: 1 level of nested object + scalar/string/list values.
 */
export function parseRichFrontmatter(content) {
	const normalized = content.replace(/\r\n/g, "\n");
	const m = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	if (!m) return { meta: null, body: content };
	const yaml = m[1];
	const body = m[2] || "";

	const result = {};
	const lines = yaml.split("\n");
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (!line.trim() || line.trim().startsWith("#")) {
			i++;
			continue;
		}

		const topMatch = line.match(/^([a-zA-Z][\w-]*):\s*(.*)$/);
		if (!topMatch) {
			i++;
			continue;
		}
		const key = topMatch[1];
		const inline = topMatch[2];

		// Block-scalar marker (e.g. "description: >")
		if (inline === ">" || inline === "|") {
			let acc = "";
			i++;
			while (i < lines.length && /^\s+/.test(lines[i])) {
				acc += `${lines[i].trim()} `;
				i++;
			}
			result[key] = acc.trim();
			continue;
		}

		// Inline value
		if (inline) {
			result[key] = parseScalar(inline);
			i++;
			continue;
		}

		// Top-level list ("- item" lines, indented or not)
		if (/^\s*-\s+/.test(lines[i + 1] ?? "")) {
			const items = [];
			i++;
			while (i < lines.length) {
				const itm = lines[i].match(/^\s*-\s+(.*)$/);
				if (!itm) break;
				items.push(parseScalar(itm[1]));
				i++;
			}
			result[key] = items;
			continue;
		}

		// Nested block — collect indented lines
		const child = {};
		i++;
		while (i < lines.length) {
			const childLine = lines[i];
			if (!childLine.startsWith("  ") && childLine.trim() !== "") break;
			if (!childLine.trim()) {
				i++;
				continue;
			}
			const cm = childLine.match(/^\s+([a-zA-Z][\w-]*):\s*(.*)$/);
			if (cm) {
				const k = cm[1];
				const v = cm[2];
				if (v.startsWith("- ") || v === "") {
					// Inline list start or list-only — collect items
					const items = [];
					if (v.startsWith("- ")) items.push(parseScalar(v.slice(2)));
					i++;
					while (i < lines.length) {
						const itm = lines[i].match(/^\s+-\s+(.*)$/);
						if (!itm) break;
						items.push(parseScalar(itm[1]));
						i++;
					}
					child[k] = items;
					continue;
				}
				child[k] = parseScalar(v);
				i++;
				continue;
			}
			i++;
		}
		result[key] = child;
	}

	return { meta: result, body };
}

function parseScalar(v) {
	const s = v.trim();
	if (s === "true") return true;
	if (s === "false") return false;
	if (s === "null" || s === "") return null;
	if (/^-?\d+$/.test(s)) return Number.parseInt(s, 10);
	if (/^-?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
	if (
		(s.startsWith('"') && s.endsWith('"')) ||
		(s.startsWith("'") && s.endsWith("'"))
	) {
		return s.slice(1, -1);
	}
	return s;
}

/**
 * Validate a SKILL.md frontmatter against the schema.
 *
 * @param {object} meta — the result of parseRichFrontmatter
 * @param {object} opts — { strict: bool, expectedName?: string }
 * @returns {{ok: boolean, errors: string[], warnings: string[]}}
 */
export function validateSkill(meta, opts = {}) {
	const errors = [];
	const warnings = [];

	if (!isObject(meta)) {
		errors.push("Could not parse frontmatter (expected YAML wrapped in ---).");
		return finalize(errors, warnings, opts);
	}

	for (const f of REQUIRED_TOP_FIELDS) {
		if (meta[f] === undefined || meta[f] === null || meta[f] === "") {
			errors.push(`Required field missing: ${f}`);
		}
	}

	if (typeof meta.name === "string" && !SLUG_RE.test(meta.name)) {
		errors.push(
			`name must match ${SLUG_RE} (lowercase alphanumeric + dash, 2-64 chars). Got: ${meta.name}`,
		);
	}

	if (
		opts.expectedName &&
		typeof meta.name === "string" &&
		meta.name !== opts.expectedName
	) {
		warnings.push(
			`name "${meta.name}" does not match directory "${opts.expectedName}".`,
		);
	}

	if (typeof meta.description === "string") {
		if (meta.description.length < MIN_DESCRIPTION_LEN) {
			warnings.push(
				`description is ${meta.description.length} chars; >=${MIN_DESCRIPTION_LEN} recommended for trigger activation.`,
			);
		}
	}

	const allowedTools = meta["allowed-tools"];
	if (typeof allowedTools === "string" || Array.isArray(allowedTools)) {
		const tools = parseAllowedTools(allowedTools);
		const unknown = tools.filter(
			(t) => !KNOWN_TOOLS.includes(t.replace(/\(.*$/, "")),
		);
		if (unknown.length > 0) {
			warnings.push(
				`allowed-tools contains unknown tool(s): ${unknown.join(", ")}. Known: ${KNOWN_TOOLS.join(", ")}`,
			);
		}
		if (tools.length === 0) {
			errors.push("allowed-tools is empty (must list at least one tool).");
		}
	}

	if (!isObject(meta.metadata)) {
		errors.push(
			"metadata block required (object with author/homepage/badi-version/category).",
		);
	} else {
		for (const f of REQUIRED_METADATA_FIELDS) {
			if (
				meta.metadata[f] === undefined ||
				meta.metadata[f] === null ||
				meta.metadata[f] === ""
			) {
				errors.push(`Required field missing: metadata.${f}`);
			}
		}
		if (
			typeof meta.metadata.homepage === "string" &&
			!URL_RE.test(meta.metadata.homepage)
		) {
			errors.push(
				`metadata.homepage must be an http(s) URL. Got: ${meta.metadata.homepage}`,
			);
		}
		if (
			typeof meta.metadata["badi-version"] === "string" &&
			!BADI_VERSION_RE.test(meta.metadata["badi-version"])
		) {
			warnings.push(
				`metadata.badi-version "${meta.metadata["badi-version"]}" does not look like a semver constraint (e.g. ">=1.14.0").`,
			);
		}
		if (
			typeof meta.metadata.category === "string" &&
			!KNOWN_CATEGORIES.includes(meta.metadata.category)
		) {
			warnings.push(
				`metadata.category "${meta.metadata.category}" is not in the known list. Known: ${KNOWN_CATEGORIES.join(", ")}`,
			);
		}
	}

	return finalize(errors, warnings, opts);
}

function finalize(errors, warnings, opts) {
	if (opts.strict) {
		// Strict mode: warnings -> errors
		const all = [...errors, ...warnings];
		return { ok: all.length === 0, errors: all, warnings: [] };
	}
	return { ok: errors.length === 0, errors, warnings };
}

/**
 * Wrapper that parses + validates file content.
 */
export function validateSkillFile(content, opts = {}) {
	const { meta } = parseRichFrontmatter(content);
	return validateSkill(meta, opts);
}
