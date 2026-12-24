/**
 * Wisp's tools, driven by hand.
 *
 * Each test is one call the way the loop makes it: validate the arguments,
 * execute, and apply only when the call succeeded. A refusal has to name what is
 * on the page — that message is the only thing that lets the model correct itself.
 */

import type { Tool, ToolOutcome } from "@autumnsgrove/lyra";
import { describe, expect, it } from "vitest";
import type { FiresideState } from "./tools";
import {
	MAX_VINES_PER_RUN,
	createAddVineTool,
	createAppendBlocksTool,
	createDeleteBlockTool,
	createInsertBlocksTool,
	createReadDraftTool,
	createReadRecentPostsTool,
	createReplaceBlockTool,
	createSetTitleTool,
} from "./tools";

const DRAFT = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.";

function state(overrides: Partial<FiresideState> = {}): FiresideState {
	return { draft: DRAFT, title: "", vines: [], applied: [], ...overrides };
}

interface Called {
	outcome: ToolOutcome;
	state: FiresideState;
}

async function call(
	tool: Tool,
	from: FiresideState,
	args: unknown,
	key = "call-1",
): Promise<Called> {
	const outcome = await tool.execute(args, {
		signal: new AbortController().signal,
		runId: "test-run",
		callId: key,
		callKey: key,
		state: from,
	});
	if (outcome.isError || tool.apply === undefined) return { outcome, state: from };
	return { outcome, state: tool.apply(from, args, outcome) as FiresideState };
}

describe("read_draft", () => {
	it("numbers the blocks on the page", async () => {
		const { outcome } = await call(createReadDraftTool(), state(), {});
		expect(outcome.isError).toBe(false);
		expect(outcome.content).toContain("3 blocks");
		expect(outcome.content).toContain("[1]\nFirst paragraph.");
		expect(outcome.content).toContain("[3]\nThird paragraph.");
	});

	it("says a blank page is blank", async () => {
		const { outcome } = await call(createReadDraftTool(), state({ draft: "" }), {});
		expect(outcome.content).toContain("blank");
	});
});

describe("editing blocks", () => {
	it("appends blocks at the end and updates the draft", async () => {
		const { outcome, state: after } = await call(createAppendBlocksTool(), state(), {
			markdown: "Fourth paragraph.\n\nFifth paragraph.",
		});
		expect(outcome.isError).toBe(false);
		expect(outcome.content).toContain("2 blocks");
		expect(outcome.content).toContain("blocks 4–5");
		expect(after.draft).toBe(`${DRAFT}\n\nFourth paragraph.\n\nFifth paragraph.`);
	});

	it("inserts after a numbered block", async () => {
		const { state: after } = await call(createInsertBlocksTool(), state(), {
			after: 1,
			markdown: "Inserted.",
		});
		expect(after.draft).toBe(
			"First paragraph.\n\nInserted.\n\nSecond paragraph.\n\nThird paragraph.",
		);
	});

	it("inserts at the top with after: 0", async () => {
		const { state: after } = await call(createInsertBlocksTool(), state(), {
			after: 0,
			markdown: "A heading",
		});
		expect(after.draft.startsWith("A heading\n\nFirst paragraph.")).toBe(true);
	});

	it("replaces one block and reports the new count", async () => {
		const { outcome, state: after } = await call(createReplaceBlockTool(), state(), {
			block: 2,
			markdown: "Second, revised.",
		});
		expect(outcome.isError).toBe(false);
		expect(outcome.content).toContain("3 blocks");
		expect(after.draft).toContain("Second, revised.");
		expect(after.draft).not.toContain("Second paragraph.");
	});

	it("deletes one block", async () => {
		const { state: after } = await call(createDeleteBlockTool(), state(), { block: 2 });
		expect(after.draft).toBe("First paragraph.\n\nThird paragraph.");
	});

	it("refuses a block that is not there, naming what is", async () => {
		const { outcome, state: after } = await call(createReplaceBlockTool(), state(), {
			block: 9,
			markdown: "Nope.",
		});
		expect(outcome.isError).toBe(true);
		expect(outcome.content).toContain("there is no block 9");
		expect(outcome.content).toContain("1, 2, 3");
		expect(after.draft).toBe(DRAFT);
	});

	it("refuses inserting past the end on a non-blank page", async () => {
		const { outcome } = await call(createInsertBlocksTool(), state(), {
			after: 4,
			markdown: "Nope.",
		});
		expect(outcome.isError).toBe(true);
		expect(outcome.content).toContain("there is no place after block 4");
	});

	it("does not apply the same call key twice", async () => {
		const tool = createAppendBlocksTool();
		const first = await call(tool, state(), { markdown: "Fourth." }, "same-key");
		// Replayed result: the same outcome applied to the state that already has it.
		const replayed = tool.apply?.(
			first.state,
			{ markdown: "Fourth." },
			first.outcome,
		) as FiresideState;
		expect(replayed.draft).toBe(first.state.draft);
	});
});

describe("add_vine", () => {
	it("resolves a quoted phrase to the editor's paragraph anchor", async () => {
		const { outcome, state: after } = await call(createAddVineTool(), state(), {
			quote: "Second paragraph",
			text: "This is the line the post earns.",
		});
		expect(outcome.isError).toBe(false);
		expect(outcome.content).toContain("paragraph 2");
		expect(after.vines).toEqual([
			{ anchor: "paragraph:2", text: "This is the line the post earns." },
		]);
	});

	it("refuses a quote that is not on the page, and names the openers", async () => {
		const { outcome, state: after } = await call(createAddVineTool(), state(), {
			quote: "the tea shop never closes",
			text: "a note",
		});
		expect(outcome.isError).toBe(true);
		expect(outcome.content).toContain("is not in the draft");
		expect(outcome.content).toContain("paragraph 1");
		expect(after.vines).toEqual([]);
	});

	it("refuses when there is no prose paragraph to anchor to", async () => {
		const { outcome } = await call(createAddVineTool(), state({ draft: "# Only a heading" }), {
			quote: "heading",
			text: "a note",
		});
		expect(outcome.isError).toBe(true);
		expect(outcome.content).toContain("no prose paragraphs");
	});

	it("stops after the per-turn ceiling", async () => {
		const full = state({
			vines: Array.from({ length: MAX_VINES_PER_RUN }, (_, index) => ({
				anchor: `paragraph:${index + 1}`,
				text: "note",
			})),
		});
		const { outcome } = await call(createAddVineTool(), full, {
			quote: "First paragraph",
			text: "one more",
		});
		expect(outcome.isError).toBe(true);
		expect(outcome.content).toContain("margin notes");
	});
});

describe("set_title", () => {
	it("sets the title when the writer names one", async () => {
		const { outcome, state: after } = await call(createSetTitleTool(), state(), {
			title: "  A busy year  ",
		});
		expect(outcome.isError).toBe(false);
		expect(after.title).toBe("A busy year");
	});
});

describe("read_my_recent_posts", () => {
	it("returns up to three excerpts with titles", async () => {
		const tool = createReadRecentPostsTool([
			{ title: "Older", excerpt: "I still leave the light on." },
		]);
		const { outcome } = await call(tool, state(), {});
		expect(outcome.content).toContain('"Older"');
		expect(outcome.content).toContain("I still leave the light on.");
	});
});
