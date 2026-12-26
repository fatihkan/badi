// Text that comes from a repository (a watcher file, the name of a file in
// the watchers directory) is escaped before it reaches the terminal.
//
// What gets escaped: the characters a terminal acts on, and the ones that
// change the order text is displayed in or hide it. That is the ASCII control
// characters, DEL, the C1 controls, and the bidi and zero-width formatting
// characters (U+061C among them).
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const ASCII_CONTROL = /[\u0000-\u001f]/g;
const FORMATTING =
	/[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

function escaped(ch) {
	return `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

/**
 * One value, quoted: `"npm test"`. JSON.stringify escapes the quote, the
 * backslash and the ASCII control characters, so the result reads back as
 * exactly one string; the rest of the list above is escaped the same way.
 */
export function printable(value) {
	return JSON.stringify(String(value)).replace(FORMATTING, escaped);
}

/**
 * JSON for a terminal or a pipe. JSON.stringify already escapes the ASCII
 * control characters; the others can only occur inside a string, where the
 * escape stands for the same character. A parser gets the value unchanged.
 */
export function printableJson(value) {
	return JSON.stringify(value, null, 2).replace(FORMATTING, escaped);
}

/**
 * Text of several lines: each line goes through printableMessage, line breaks
 * and tabs stay.
 */
export function printableLines(text) {
	return String(text)
		.split(/\r?\n/)
		.map((line) => line.split("\t").map(printableMessage).join("\t"))
		.join("\n");
}

/**
 * A whole message, not quoted: the characters above are escaped and the rest
 * is left as it is. For an error message that may carry a path.
 */
export function printableMessage(text) {
	return String(text)
		.replace(ASCII_CONTROL, escaped)
		.replace(FORMATTING, escaped);
}
