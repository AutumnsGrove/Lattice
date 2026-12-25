/**
 * The one Fireside recipe: a real loop with hands.
 *
 * The old shape had two recipes — a listening turn with one read tool and a
 * separate drafting pass that proposed a finished draft for a person to accept.
 * That split is what made the fire feel like an interview: nothing the writer
 * said could change the page until the draft pass, and the draft pass only ran
 * when they pressed a button. Here there is one recipe whose tools write.
 *
 * Two numbers are deliberate (spec, "How it is built"):
 *
 * - **Steps are derived, never declared.** `2 × tools + 2` is one call and one
 *   retry per tool, plus the opening turn and the final reply. Ten tools give
 *   22 steps — enough for read → edit → re-read → edit → reply with room to
 *   correct a refused block number inside the same turn.
 * - **No cost, token or time limit.** The key is the writer's own (BYOK), so a
 *   limit here would be Grove deciding how much of their money to spend.
 *
 * `ending: "reply"` is still right: the model can call as many tools as it needs,
 * and the turn finishes when it answers the writer in prose. `reminders: 0` —
 * prose is the answer, so a nudge would be the loop arguing with a correct finish.
 */

import { defineRecipe, type JsonObject, type Recipe } from "@autumnsgrove/lyra";
import { buildTurnInstructions } from "./instructions";
import { NO_CURIOS, type CurioLibrary } from "./curios";
import { NO_PAGES, type PageLibrary } from "./pages";
import {
	createAddVineTool,
	createAppendBlocksTool,
	createDeleteBlockTool,
	createInsertBlocksTool,
	createReadCurioTool,
	createReadDraftTool,
	createReadPageTool,
	createReadRecentPostsTool,
	createReplaceBlockTool,
	createSetTitleTool,
	type FiresideState,
	type RecentPost,
} from "./tools";

export const FIRESIDE_TURN_RECIPE = "fireside-turn";
/**
 * 3 — `read_page` and `read_curio` landed: the fire can read the writer's other
 * pages and their curios (gallery, guestbook, polls, timeline), read-only.
 */
export const FIRESIDE_RECIPE_VERSION = 3;

/**
 * Steps for a recipe with `tools` tools: one call and one retry each, plus the
 * opening turn and the answer. Never written as a literal at a call site.
 */
export function stepsFor(toolCount: number): number {
	return 2 * toolCount + 2;
}

/**
 * Sized to the model, with a policy cap. A window costs nothing until it is
 * reached; a small one only spends a summary call and throws detail away.
 */
export const FIRESIDE_COMPACTION = {
	contextWindow: 120_000,
	reserveTokens: 4_000,
	keepTokens: 40_000,
} as const;

/**
 * The page the run starts from, plus the conversation so far.
 *
 * `history` is *rendered by the route* from `fireside_messages` — never accepted
 * from a request body — and its writer lines are already wrapped by
 * `secureUserContent` when they arrive. `title` is optional so an older caller
 * without one still works.
 */
const TURN_INPUT: JsonObject = {
	type: "object",
	properties: {
		draft: { type: "string" },
		title: { type: "string" },
		history: { type: "string" },
	},
	required: ["draft"],
};

export interface TurnRecipeOptions {
	/** The editor's words. Read by `read_draft`; never typed back at the model by setup. */
	draft: string;
	/** The post's title as it stands, so `set_title` knows what it is changing. */
	title?: string;
	/** Titles and short excerpts of the writer's published posts. May be empty. */
	recentPosts?: readonly RecentPost[];
	/** The writer's other pages, read by `read_page`. Empty when there is no DB. */
	pages?: PageLibrary;
	/** The writer's curios, read by `read_curio`. Empty when there is no DB. */
	curios?: CurioLibrary;
}

/** One turn: read the page, write what the writer said, answer in prose. */
export function createFiresideTurnRecipe({
	draft,
	title = "",
	recentPosts = [],
	pages = NO_PAGES,
	curios = NO_CURIOS,
}: TurnRecipeOptions): Recipe<FiresideState> {
	const hasDraft = draft.trim().length > 0;
	const tools = [
		createReadDraftTool(),
		createReadPageTool(pages),
		createReadCurioTool(curios),
		createAppendBlocksTool(),
		createInsertBlocksTool(),
		createReplaceBlockTool(),
		createDeleteBlockTool(),
		createAddVineTool(),
		createSetTitleTool(),
		createReadRecentPostsTool(recentPosts),
	];

	return defineRecipe({
		name: FIRESIDE_TURN_RECIPE,
		version: FIRESIDE_RECIPE_VERSION,
		instructions: buildTurnInstructions({ hasDraft }),
		input: TURN_INPUT,
		setup: (input) => {
			const {
				draft: inputDraft,
				title: inputTitle,
				history,
			} = input as { draft?: string; title?: string; history?: string };
			const pageDraft = inputDraft ?? draft;
			const pageTitle = inputTitle ?? title;
			const words = pageDraft.trim().split(/\s+/).filter(Boolean).length;
			const trimmedTitle = pageTitle.trim();
			const titleNote = trimmedTitle === "" ? "" : `, titled "${trimmedTitle}"`;
			const page = hasDraft
				? `The writer has ${words} word${words === 1 ? "" : "s"} on the page${titleNote}. Call \`read_draft\` to see them.`
				: `The page is blank${titleNote} — the writer has not started writing yet.`;

			return {
				message: history === undefined || history === "" ? page : `${history}\n\n${page}`,
				state: { draft: pageDraft, title: pageTitle, vines: [], applied: [] },
			};
		},
		tools,
		limits: { steps: stepsFor(tools.length) },
		compaction: FIRESIDE_COMPACTION,
		// Prose is the answer, so the "stopped without finishing" nudge has nothing to
		// ask for; the reply *is* the finish.
		ending: "reply",
		stuck: { reminders: 0 },
	});
}
