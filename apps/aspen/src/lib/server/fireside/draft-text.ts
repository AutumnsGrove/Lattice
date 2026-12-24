/**
 * Reading a draft the way the editor numbers its paragraphs.
 *
 * The editor counts `paragraph:N` anchors from the *rendered* preview, `:scope >
 * p` over the markdown's output — direct-child paragraphs only, so a paragraph
 * inside a blockquote or a list is not one of the numbered paragraphs. This file
 * reproduces that count from the markdown source without a parser, and the rules
 * below are the ones that decide it. Anything it is unsure about is treated as
 * *not a paragraph*, because a vine that lands on the wrong paragraph is worse
 * than a vine the tool refuses.
 */

/** Block starts that do not render as a top-level `<p>`. */
const NOT_A_PARAGRAPH =
	/^(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\||```|~~~|<!--|<|(?:---+|\*\*\*+|___+)\s*$)/;

/**
 * The markdown's top-level paragraphs, in the order the editor numbers them.
 *
 * A paragraph is a run of lines separated from its neighbours by a blank line,
 * whose first line does not start a different block. Fenced code is skipped
 * whole, including its closing fence, so a `# comment` inside a code block does
 * not become a heading and shift every anchor after it.
 */
export function topLevelParagraphs(markdown: string): string[] {
	const paragraphs: string[] = [];
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");

	let block: string[] = [];
	let fence: string | null = null;

	const flush = () => {
		if (block.length === 0) return;
		const first = block[0] ?? "";
		if (!NOT_A_PARAGRAPH.test(first.trim()) && !/^\s{4,}/.test(first)) {
			paragraphs.push(block.join(" ").replace(/\s+/g, " ").trim());
		}
		block = [];
	};

	for (const line of lines) {
		const trimmed = line.trim();

		if (fence !== null) {
			if (trimmed.startsWith(fence)) fence = null;
			continue;
		}
		if (/^(?:```|~~~)/.test(trimmed)) {
			flush();
			fence = trimmed.slice(0, 3);
			continue;
		}
		if (trimmed === "") {
			flush();
			continue;
		}
		block.push(trimmed);
	}
	flush();

	return paragraphs;
}

/** Whitespace-insensitive form: a quote copied across a line break still matches. */
export function normalise(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

export interface ParagraphMatch {
	/** 1-indexed, matching the editor's `:scope > p` count. */
	anchor: string;
	/** The paragraph the quote was found in, for the tool's answer to the model. */
	paragraph: string;
}

/**
 * The paragraph a quote belongs to, or nothing.
 *
 * The quote is matched on its own text after whitespace normalisation, so the
 * model may quote one sentence out of a long paragraph — which is what it will
 * naturally do — and still land on the right anchor.
 */
export function findParagraph(
	paragraphs: readonly string[],
	quote: string,
): ParagraphMatch | undefined {
	const needle = normalise(quote);
	if (needle === "") return undefined;

	for (const [index, paragraph] of paragraphs.entries()) {
		if (normalise(paragraph).includes(needle)) {
			return { anchor: `paragraph:${index + 1}`, paragraph };
		}
	}
	return undefined;
}
