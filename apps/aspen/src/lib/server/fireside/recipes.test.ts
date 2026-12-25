/**
 * The recipe, through Lyra's loop, against a scripted model.
 *
 * The tool tests drive each tool by hand; this proves the loop is a loop: the
 * model can read, edit, re-read and edit again inside one turn, get a refusal
 * back for a block that does not exist, fix it, and finish with prose.
 */

import { runTask, type Recipe, type RunResult } from "@autumnsgrove/lyra";
import { counterIds, memoryStorage } from "@autumnsgrove/lyra/memory";
import { fakeClock, scriptedModel, type ScriptedTurn } from "@autumnsgrove/lyra/testkit";
import { describe, expect, it } from "vitest";
import { createFiresideTurnRecipe, stepsFor } from "./recipes";
import type { FiresideState } from "./tools";

const DRAFT = [
	"The sign says eight. The lights say otherwise.",
	"",
	"I have been the last one in the room more times than I can count, and I have never once been the one who turned the key.",
].join("\n");

async function run(
	recipe: Recipe<FiresideState>,
	turns: readonly ScriptedTurn[],
	inputValue: Record<string, unknown> = { draft: DRAFT, title: "A busy year" },
): Promise<{ result: RunResult; record: string }> {
	const clock = fakeClock();
	const storage = memoryStorage();

	const result = await runTask({
		runId: "run-1",
		task: recipe.name,
		host: "test",
		input: "start",
		inputValue: inputValue as never,
		setup: recipe.setup,
		system: recipe.instructions,
		tools: recipe.tools,
		model: scriptedModel(turns, { clock }),
		storage,
		clock,
		ids: counterIds(),
		limits: recipe.limits,
		ending: (recipe as { ending?: "reply" | "done-check" }).ending,
		signal: new AbortController().signal,
	});

	return { result, record: storage.saved().join("\n") };
}

function finalState(result: RunResult): FiresideState {
	return result.state as FiresideState;
}

describe("the recipe", () => {
	const recipe = createFiresideTurnRecipe({
		draft: DRAFT,
		recentPosts: [{ title: "Older post", excerpt: "I still leave the light on." }],
	});

	it("derives its step budget from the ten tools and never caps cost, tokens or time", () => {
		expect(stepsFor(1)).toBe(4);
		expect(recipe.tools).toHaveLength(10);
		expect(recipe.limits?.steps).toBe(stepsFor(recipe.tools.length));
		expect(recipe.limits?.steps).toBe(22);
		expect(recipe.limits).not.toHaveProperty("cost");
		expect(recipe.limits).not.toHaveProperty("tokens");
		expect(recipe.limits).not.toHaveProperty("timeMs");
	});

	it("ends on a reply, and nudges no one", () => {
		expect((recipe as { ending?: string }).ending).toBe("reply");
		expect(recipe.stuck?.reminders).toBe(0);
		expect(recipe.tools.some((tool) => tool.finish === true)).toBe(false);
	});

	it("tells the model to act in the same turn and to leave anchors alone", () => {
		expect(recipe.instructions).toContain("same turn");
		expect(recipe.instructions).toContain("anchors");
		expect(recipe.instructions).toContain("add_vine");
	});

	it("reads the draft, writes into the page, leaves a margin note, and replies", async () => {
		const { result, record } = await run(recipe, [
			{ toolCalls: [{ id: "t1", name: "read_draft" }] },
			{
				toolCalls: [
					{
						id: "t2",
						name: "append_blocks",
						args: { markdown: "And then I found the grove." },
					},
				],
			},
			{
				toolCalls: [
					{
						id: "t3",
						name: "add_vine",
						args: {
							quote: "The sign says eight",
							text: "This is the line the whole post earns.",
						},
					},
				],
			},
			{ text: "Put the grove in, and left a note on the sign." },
		]);

		expect(result.reason).toBe("done");
		const state = finalState(result);
		expect(state.draft).toContain("And then I found the grove.");
		expect(state.vines).toEqual([
			{ anchor: "paragraph:1", text: "This is the line the whole post earns." },
		]);
		expect(record).toContain("The sign says eight.");
		expect(record).toContain("Put the grove in");
	});

	it("lets a refusal name the wrong block, and the model fixes it in the same turn", async () => {
		const { result, record } = await run(recipe, [
			{
				toolCalls: [{ id: "t1", name: "replace_block", args: { block: 9, markdown: "Nope." } }],
			},
			{
				toolCalls: [
					{
						id: "t2",
						name: "replace_block",
						args: { block: 2, markdown: "I have been the last one in the room." },
					},
				],
			},
			{ text: "Tightened that second paragraph." },
		]);

		expect(result.reason).toBe("done");
		expect(record).toContain("there is no block 9");
		expect(finalState(result).draft).toContain("I have been the last one in the room.");
		expect(finalState(result).draft).not.toContain("more times than I can count");
	});

	it("writes the first words on a blank page without asking first", async () => {
		const blank = createFiresideTurnRecipe({ draft: "" });
		const { result } = await run(
			blank,
			[
				{
					toolCalls: [
						{
							id: "t1",
							name: "append_blocks",
							args: { markdown: "I want to write about building a home online." },
						},
					],
				},
				{ text: "Started the page with that." },
			],
			{ draft: "", title: "" },
		);

		expect(result.reason).toBe("done");
		expect(finalState(result).draft).toBe("I want to write about building a home online.");
	});

	it("refuses a vine quote that is not on the page, and the model corrects it", async () => {
		const { result, record } = await run(recipe, [
			{
				toolCalls: [
					{
						id: "t1",
						name: "add_vine",
						args: { quote: "the tea shop never closes", text: "a note" },
					},
				],
			},
			{
				toolCalls: [
					{
						id: "t2",
						name: "add_vine",
						args: { quote: "The lights say otherwise", text: "a note" },
					},
				],
			},
			{ text: "Noted that in the margin." },
		]);

		expect(result.reason).toBe("done");
		expect(record).toContain("is not in the draft");
		expect(finalState(result).vines).toHaveLength(1);
		expect(finalState(result).vines[0]?.anchor).toBe("paragraph:1");
	});

	it("sets the title and hears the writer's past posts when asked", async () => {
		const { result, record } = await run(recipe, [
			{ toolCalls: [{ id: "t1", name: "read_my_recent_posts" }] },
			{
				toolCalls: [{ id: "t2", name: "set_title", args: { title: "Eight" } }],
			},
			{ text: "Named it." },
		]);

		expect(result.reason).toBe("done");
		expect(record).toContain("I still leave the light on.");
		expect(finalState(result).title).toBe("Eight");
	});

	it("reads the page as it is after an edit, not the draft the run started with", async () => {
		const { result, record } = await run(recipe, [
			{
				toolCalls: [{ id: "t1", name: "append_blocks", args: { markdown: "A fourth paragraph." } }],
			},
			{ toolCalls: [{ id: "t2", name: "read_draft" }] },
			{ text: "Done." },
		]);

		expect(result.reason).toBe("done");
		expect(record).toContain("[3]");
		// The read came after the append, so the record carries the new block.
		const readIndex = record.indexOf("A fourth paragraph.");
		expect(readIndex).toBeGreaterThan(-1);
	});

	it("reads the writer's other pages and curios when asked", async () => {
		const withLibraries = createFiresideTurnRecipe({
			draft: DRAFT,
			pages: {
				index: async () => [
					{ slug: "about", title: "About", type: "page", updatedAt: 1_768_234_673 },
				],
				read: async (slug) =>
					slug === "about"
						? {
								slug: "about",
								title: "About",
								type: "page",
								updatedAt: 1_768_234_673,
								description: null,
								markdown: "I keep a garden of small things.",
								truncated: false,
							}
						: null,
			},
			curios: {
				index: async () => [{ id: "gallery", name: "Gallery", summary: "3 images" }],
				read: async (id) => (id === "gallery" ? '- "Fern" (2026-01-01)' : null),
			},
		});

		const { result, record } = await run(withLibraries, [
			{ toolCalls: [{ id: "t1", name: "read_page", args: { slug: "about" } }] },
			{ toolCalls: [{ id: "t2", name: "read_curio", args: { curio: "gallery" } }] },
			{ text: "Read both." },
		]);

		expect(result.reason).toBe("done");
		expect(record).toContain("I keep a garden of small things.");
		expect(record).toContain("Fern");
	});

	it("finishes on prose with no tools at all", async () => {
		const { result } = await run(recipe, [
			{ text: "The page is already saying it. Want me to tighten the second line?" },
		]);
		expect(result.reason).toBe("done");
	});
});
