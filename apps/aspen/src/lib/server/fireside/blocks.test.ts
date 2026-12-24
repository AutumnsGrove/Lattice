/**
 * Blocks: the handles Wisp edits by.
 *
 * The parser is the one thing every edit relies on, so these tests hold the two
 * promises that matter: a code fence stays one block, and every edit refuses a
 * number that is not on the page while naming what is.
 */

import { describe, expect, it } from "vitest";
import {
	appendBlocks,
	deleteBlock,
	describeBlocks,
	insertBlocks,
	joinBlocks,
	replaceBlock,
	splitBlocks,
} from "./blocks";

describe("splitBlocks", () => {
	it("splits on blank lines and keeps multi-line blocks whole", () => {
		const markdown = "One line\nand its continuation.\n\nSecond block.\n\nThird.";
		expect(splitBlocks(markdown)).toEqual([
			"One line\nand its continuation.",
			"Second block.",
			"Third.",
		]);
	});

	it("does not split inside a fenced code block", () => {
		const markdown = "Before.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter.";
		expect(splitBlocks(markdown)).toEqual([
			"Before.",
			"```ts\nconst a = 1;\n\nconst b = 2;\n```",
			"After.",
		]);
	});

	it("round-trips through joinBlocks", () => {
		const markdown = "# Heading\n\nFirst paragraph.\n\nSecond paragraph.";
		expect(joinBlocks(splitBlocks(markdown))).toBe(markdown);
	});

	it("is empty for a blank page", () => {
		expect(splitBlocks("  \n\n \n")).toEqual([]);
	});
});

describe("describeBlocks", () => {
	it("numbers every block and says the count", () => {
		const shown = describeBlocks("First.\n\nSecond.");
		expect(shown).toContain("2 blocks");
		expect(shown).toContain("[1]\nFirst.");
		expect(shown).toContain("[2]\nSecond.");
	});

	it("says a blank page plainly", () => {
		expect(describeBlocks("")).toContain("blank");
	});

	it("explains that editor anchors are plumbing, not blanks", () => {
		const shown = describeBlocks("Before.\n\n<!-- anchor:speed-note -->\n\nAfter.");
		expect(shown).toContain("margin-note anchors");
	});

	it("cuts a huge page with a note rather than hiding the fact", () => {
		const long = Array.from({ length: 50 }, (_, index) => `Block ${index + 1}.`).join("\n\n");
		const shown = describeBlocks(long, 200);
		expect(shown).toContain("50 blocks");
		expect(shown).toContain("not shown");
	});
});

describe("edits", () => {
	const DRAFT = "First.\n\nSecond.\n\nThird.";

	it("appends at the end", () => {
		const result = appendBlocks(DRAFT, "Fourth.");
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.blocks).toEqual(["First.", "Second.", "Third.", "Fourth."]);
	});

	it("inserts after a block and at the top with 0", () => {
		const after = insertBlocks(DRAFT, 1, "One and a half.");
		expect(after.ok && after.blocks).toEqual(["First.", "One and a half.", "Second.", "Third."]);

		const top = insertBlocks(DRAFT, 0, "Heading");
		expect(top.ok && top.blocks[0]).toBe("Heading");
	});

	it("replaces one block, possibly with more than one", () => {
		const result = replaceBlock(DRAFT, 2, "New second.\n\nAnother block.");
		expect(result.ok && result.blocks).toEqual([
			"First.",
			"New second.",
			"Another block.",
			"Third.",
		]);
	});

	it("deletes one block", () => {
		const result = deleteBlock(DRAFT, 2);
		expect(result.ok && result.blocks).toEqual(["First.", "Third."]);
	});

	it("refuses a block that is not there, and says how many there are", () => {
		const result = replaceBlock(DRAFT, 7, "Nope.");
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.message).toContain("3 blocks, numbered 1–3");
		}
	});

	it("refuses inserting past the end, but allows 0 on a blank page", () => {
		const past = insertBlocks(DRAFT, 4, "Nope.");
		expect(past.ok).toBe(false);

		const blank = insertBlocks("", 0, "First words.");
		expect(blank.ok && blank.draft).toBe("First words.");
	});

	it("refuses empty text and empty blocks", () => {
		expect(appendBlocks(DRAFT, "   ").ok).toBe(false);
		expect(replaceBlock(DRAFT, 1, "").ok).toBe(false);
	});
});
