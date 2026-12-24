/**
 * The draft, as numbered blocks.
 *
 * Wisp edits the page block by block instead of rewriting the whole document. A
 * block is what the editor already treats as one unit: a run of lines separated
 * from its neighbours by a blank line. Blank lines inside a fenced code block do
 * not split — the fence is tracked — so a code sample stays one block.
 *
 * The numbers here are the model's handles: `[1]`, `[2]`, … in document order.
 * Every edit returns a fresh draft; numbers after the edit shift, which is why
 * `read_draft` is cheap and the tool answers say how many blocks there are now.
 */

/** Continuity note said when `read_draft` cannot show every block. */
export const BLOCKS_TRUNCATED =
	"… some blocks are not shown to keep this readable. The header still has the total; you can append, or insert/delete after a number you can see.";

/** The blank-line-separated top-level blocks of a markdown document, fences intact. */
export function splitBlocks(markdown: string): string[] {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const blocks: string[] = [];
	let current: string[] = [];
	let fence: string | null = null;

	const flush = () => {
		const block = current.join("\n").trim();
		if (block !== "") blocks.push(block);
		current = [];
	};

	for (const line of lines) {
		const trimmed = line.trim();

		if (fence !== null) {
			current.push(line);
			if (trimmed.startsWith(fence)) fence = null;
			continue;
		}

		if (/^(?:```|~~~)/.test(trimmed)) {
			fence = trimmed.slice(0, 3);
			current.push(line);
			continue;
		}

		if (trimmed === "") {
			flush();
			continue;
		}

		current.push(line);
	}

	flush();
	return blocks;
}

/** Put blocks back the way the editor holds them — blank line between, nothing dangling. */
export function joinBlocks(blocks: readonly string[]): string {
	return blocks
		.map((block) => block.trim())
		.filter((block) => block !== "")
		.join("\n\n");
}

/** How the page is described to the model, so it can refer to a block. */
export function describeBlockRange(count: number): string {
	if (count === 0) return "the page is blank — there are no blocks yet";
	if (count === 1) return "there is 1 block, numbered 1";
	return `there are ${count} blocks, numbered 1–${count}`;
}

/**
 * The page as the model reads it: numbered blocks, plus the count so it knows
 * what `insert_blocks` will accept. Long pages are cut with a note rather than
 * silently handed over in full.
 */
export function describeBlocks(markdown: string, maxChars = 12_000): string {
	const blocks = splitBlocks(markdown);
	if (blocks.length === 0) {
		return "The page is blank — no blocks yet. Use append_blocks to write the first one.";
	}

	const words = markdown.trim().split(/\s+/).filter(Boolean).length;
	const header = `The page has ${blocks.length} block${blocks.length === 1 ? "" : "s"} (${describeBlockRange(blocks.length)}), ${words} word${words === 1 ? "" : "s"} in all. Edit tools use these block numbers; numbers change after every edit, so read again before relying on a number you saw earlier.`;

	const anchorNote = /^<!--\s*anchor:/m.test(markdown)
		? "Lines like `<!-- anchor:name -->` on the page are the editor's margin-note anchors. Leave them where they are — they are plumbing, not blanks to fill."
		: "";

	const parts = [header, ...(anchorNote === "" ? [] : [anchorNote])];
	let used = parts.join("\n\n").length;
	let shown = 0;

	for (const [index, block] of blocks.entries()) {
		const rendered = `[${index + 1}]\n${block}`;
		if (shown > 0 && used + rendered.length + 2 > maxChars) break;
		parts.push(rendered);
		used += rendered.length + 2;
		shown += 1;
	}

	if (shown < blocks.length) {
		parts.push(`[${shown + 1}–${blocks.length} not shown]\n${BLOCKS_TRUNCATED}`);
	}

	return parts.join("\n\n");
}

/** The successful half of every edit: the new block list and the draft it makes. */
export interface BlockEditOk {
	ok: true;
	blocks: string[];
	draft: string;
}

/** A refusal is ordinary — the model reads it and tries again inside the loop. */
export interface BlockEditError {
	ok: false;
	message: string;
}

export type BlockEdit = BlockEditOk | BlockEditError;

function edited(blocks: string[]): BlockEditOk {
	return { ok: true, blocks, draft: joinBlocks(blocks) };
}

function refused(message: string): BlockEditError {
	return { ok: false, message };
}

function requireText(text: string, verb: string): BlockEditError | null {
	if (text.trim() === "") {
		return refused(`${verb} needs some text — the markdown was empty`);
	}
	return null;
}

/** Add one or more blocks at the end of the page. */
export function appendBlocks(draft: string, markdown: string): BlockEdit {
	const empty = requireText(markdown, "appending");
	if (empty) return empty;

	const addition = splitBlocks(markdown);
	if (addition.length === 0) return refused("appending needs some text — the markdown was empty");

	const blocks = splitBlocks(draft);
	return edited([...blocks, ...addition]);
}

/** Insert one or more blocks after block `after`; `after: 0` puts them at the top. */
export function insertBlocks(draft: string, after: number, markdown: string): BlockEdit {
	const empty = requireText(markdown, "inserting");
	if (empty) return empty;

	const addition = splitBlocks(markdown);
	if (addition.length === 0) return refused("inserting needs some text — the markdown was empty");

	const blocks = splitBlocks(draft);
	if (!Number.isInteger(after) || after < 0 || after > blocks.length) {
		return refused(
			`there is no place after block ${after}: ${describeBlockRange(blocks.length)}. Use 0 to insert at the very top.`,
		);
	}

	return edited([...blocks.slice(0, after), ...addition, ...blocks.slice(after)]);
}

/** Replace one block with new text (which may be one or several blocks). */
export function replaceBlock(draft: string, block: number, markdown: string): BlockEdit {
	const empty = requireText(markdown, "replacing");
	if (empty) return empty;

	const replacement = splitBlocks(markdown);
	if (replacement.length === 0) {
		return refused("replacing needs some text — use delete_block to remove a block instead");
	}

	const blocks = splitBlocks(draft);
	if (!Number.isInteger(block) || block < 1 || block > blocks.length) {
		return refused(
			`there is no block ${block}: ${describeBlockRange(blocks.length)}.${blocks.length > 0 ? ` The blocks are ${blocks.map((_, index) => index + 1).join(", ")}.` : ""}`,
		);
	}

	return edited([...blocks.slice(0, block - 1), ...replacement, ...blocks.slice(block)]);
}

/** Remove one block. */
export function deleteBlock(draft: string, block: number): BlockEdit {
	const blocks = splitBlocks(draft);
	if (!Number.isInteger(block) || block < 1 || block > blocks.length) {
		return refused(
			`there is no block ${block}: ${describeBlockRange(blocks.length)}.${blocks.length > 0 ? ` The blocks are ${blocks.map((_, index) => index + 1).join(", ")}.` : ""}`,
		);
	}

	return edited([...blocks.slice(0, block - 1), ...blocks.slice(block)]);
}
