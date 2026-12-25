/**
 * Fireside's tools: eyes and hands on the writer's page.
 *
 * The old turn run had one tool (`read_draft`) and a rule against rewriting, so
 * the fire could only interview. Now the tools are how what the writer says gets
 * onto the page: block edits, margin notes, and a title — plus the reads that
 * keep it grounded (`read_draft`, `read_page`, `read_curio`,
 * `read_my_recent_posts`). The reads outside the draft are read-only: they hand
 * the model context, never a way to change anything else on the site.
 *
 * The bar stays the timeline's: **the model cannot say the thing correctly
 * without it.** It cannot see the page's block numbers, attach a margin note to
 * the right paragraph, or know how this writer sounds. Every refusal names what
 * *is* on the page, so the model corrects itself inside the loop rather than
 * guessing again.
 *
 * Tools carry no `risk` label on purpose: these calls are the point of the
 * feature, and a recipe that asked a person to approve every paragraph would be
 * the accept step we just removed. The writer's undo is the approval.
 */

import {
	NO_PARAMETERS,
	defineTool,
	type Tool,
	type ToolContext,
	type ToolOutcome,
} from "@autumnsgrove/lyra";
import {
	appendBlocks,
	deleteBlock,
	describeBlocks,
	insertBlocks,
	joinBlocks,
	replaceBlock,
	splitBlocks,
} from "./blocks";
import { findParagraph, topLevelParagraphs } from "./draft-text";
import type { PageLibrary } from "./pages";
import { CURIOS, type CurioLibrary } from "./curios";

/** A post the writer has published before, for the run to hear their voice. */
export interface RecentPost {
	title: string;
	excerpt: string;
}

/** A margin note, anchored to the editor's own paragraph numbering. */
export interface FiresideVine {
	anchor: string;
	text: string;
}

/** What a fireside run carries, and the only thing its tools write. */
export interface FiresideState {
	draft: string;
	title: string;
	/** Margin notes added during this run, returned to the editor. */
	vines: FiresideVine[];
	/** `callKey`s already applied, so a replayed result cannot land twice. */
	applied: string[];
}

export const READ_DRAFT_BYTES = 16_000;
export const READ_RECENT_POSTS_BYTES = 6_000;
export const READ_PAGE_BYTES = 12_000;
export const READ_CURIO_BYTES = 12_000;
/** One edit's ceiling. A turn can make several edits; no single one is a pasted essay. */
export const MAX_BLOCK_CHARS = 4_000;
export const MAX_VINES_PER_RUN = 6;

const APPEND_INPUT = {
	type: "object",
	properties: { markdown: { type: "string", minLength: 1, maxLength: MAX_BLOCK_CHARS } },
	required: ["markdown"],
} as const;

const INSERT_INPUT = {
	type: "object",
	properties: {
		after: { type: "integer", minimum: 0, maximum: 999 },
		markdown: { type: "string", minLength: 1, maxLength: MAX_BLOCK_CHARS },
	},
	required: ["after", "markdown"],
} as const;

const REPLACE_INPUT = {
	type: "object",
	properties: {
		block: { type: "integer", minimum: 1, maximum: 999 },
		markdown: { type: "string", minLength: 1, maxLength: MAX_BLOCK_CHARS },
	},
	required: ["block", "markdown"],
} as const;

const DELETE_INPUT = {
	type: "object",
	properties: { block: { type: "integer", minimum: 1, maximum: 999 } },
	required: ["block"],
} as const;

const VINE_INPUT = {
	type: "object",
	properties: {
		quote: { type: "string", minLength: 1, maxLength: 400 },
		text: { type: "string", minLength: 1, maxLength: 280 },
	},
	required: ["quote", "text"],
} as const;

const TITLE_INPUT = {
	type: "object",
	properties: { title: { type: "string", minLength: 1, maxLength: 120 } },
	required: ["title"],
} as const;

const READ_PAGE_INPUT = {
	type: "object",
	properties: { slug: { type: "string", minLength: 1, maxLength: 200 } },
} as const;

const READ_CURIO_INPUT = {
	type: "object",
	properties: {
		curio: { type: "string", minLength: 1, maxLength: 60 },
		limit: { type: "integer", minimum: 1, maximum: 50 },
	},
} as const;

function dateText(unixSeconds: number): string {
	if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "unknown";
	return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

function pageCount(n: number): string {
	return `${n} page${n === 1 ? "" : "s"}`;
}

function blockCount(n: number): string {
	return `${n} block${n === 1 ? "" : "s"}`;
}

function rangeText(first: number, last: number): string {
	return first === last ? `block ${first}` : `blocks ${first}–${last}`;
}

function detailsOf(outcome: ToolOutcome): Record<string, unknown> {
	const details = outcome.details;
	return typeof details === "object" && details !== null && !Array.isArray(details)
		? (details as Record<string, unknown>)
		: {};
}

function keyOf(outcome: ToolOutcome): string | undefined {
	const key = detailsOf(outcome).key;
	return typeof key === "string" ? key : undefined;
}

function alreadyApplied(state: FiresideState, key: string | undefined): boolean {
	return key !== undefined && state.applied.includes(key);
}

function withApplied(state: FiresideState, key: string | undefined): string[] {
	return key === undefined ? state.applied : [...state.applied, key];
}

/** The shared `apply` of every tool that yields a new block list. */
function applyBlocks(state: FiresideState, outcome: ToolOutcome): FiresideState {
	const details = detailsOf(outcome);
	const key = keyOf(outcome);
	if (alreadyApplied(state, key)) return state;

	const blocks = Array.isArray(details.blocks)
		? details.blocks.filter((block): block is string => typeof block === "string")
		: null;
	if (blocks === null) return state;

	return { ...state, draft: joinBlocks(blocks), applied: withApplied(state, key) };
}

/**
 * `read_draft` — the page as the editor holds it, numbered by block.
 *
 * Reads the live state, not the draft the run started with: after an edit, the
 * numbers have moved and only the current page knows where they are.
 */
export function createReadDraftTool(): Tool {
	return defineTool({
		name: "read_draft",
		description:
			"Read the current page as numbered blocks. Call this before editing and again after edits when you need current block numbers — every edit shifts them.",
		parameters: NO_PARAMETERS,
		safeToRepeat: true,
		maxResultBytes: READ_DRAFT_BYTES,
		async execute(_args, ctx: ToolContext<FiresideState>) {
			const blocks = splitBlocks(ctx.state.draft);
			return {
				isError: false,
				content: describeBlocks(ctx.state.draft),
				details: { blocks: blocks.length },
			};
		},
	});
}

/**
 * `read_page` — the writer's other pages, not the one being written.
 *
 * No slug lists what exists; a slug reads that one page, bounded. A missing slug
 * is refused with the real list, so the model corrects itself in the loop.
 */
export function createReadPageTool(pages: PageLibrary): Tool {
	return defineTool({
		name: "read_page",
		description:
			"Read this writer's other pages. Call with no slug for the list of pages; call with a slug to read that page's text. Read-only — pages cannot be edited with this tool.",
		parameters: READ_PAGE_INPUT,
		safeToRepeat: true,
		maxResultBytes: READ_PAGE_BYTES,
		async execute(args): Promise<ToolOutcome> {
			const slug = typeof args.slug === "string" ? args.slug.trim() : "";

			if (slug === "") {
				const index = await pages.index();
				if (index.length === 0) {
					return { isError: false, content: "this writer has no other pages yet" };
				}
				const lines = index.map(
					(page) =>
						`- ${page.slug} — "${page.title}" (${page.type}, updated ${dateText(page.updatedAt)})`,
				);
				return {
					isError: false,
					content: `${pageCount(index.length)} on this site:\n${lines.join("\n")}`,
					details: { count: index.length },
				};
			}

			const page = await pages.read(slug);
			if (page === null) {
				const index = await pages.index();
				const what =
					index.length === 0
						? "this writer has no pages"
						: `the pages are: ${index.map((entry) => entry.slug).join(", ")}`;
				return { isError: true, content: `there is no page called "${slug}" — ${what}` };
			}

			const description = page.description ? `\ndescription: ${page.description}` : "";
			const body =
				page.markdown.trim() === ""
					? "\n(no text on this page)"
					: `\n\n${page.markdown.trim()}${
							page.truncated ? "\n\n(truncated — the page is longer than this read)" : ""
						}`;

			return {
				isError: false,
				content: `# ${page.title}\nslug: ${page.slug} (${page.type}, updated ${dateText(page.updatedAt)})${description}${body}`,
				details: { slug: page.slug, truncated: page.truncated },
			};
		},
	});
}

/**
 * `read_curio` — what the writer keeps in their curios (gallery, guestbook,
 * polls, timeline). The registry decides what exists; a named read is bounded.
 */
export function createReadCurioTool(curios: CurioLibrary): Tool {
	return defineTool({
		name: "read_curio",
		description:
			"Read this writer's curios — gallery, guestbook, polls, timeline. Call with no curio for the list of what they have; call with a curio name to read it. Read-only.",
		parameters: READ_CURIO_INPUT,
		safeToRepeat: true,
		maxResultBytes: READ_CURIO_BYTES,
		async execute(args): Promise<ToolOutcome> {
			const requested = typeof args.curio === "string" ? args.curio.trim().toLowerCase() : "";

			if (requested === "") {
				const index = await curios.index();
				if (index.length === 0) {
					return { isError: false, content: "this writer has not set up any curios yet" };
				}
				const lines = index.map((entry) => `- ${entry.id} — ${entry.name}: ${entry.summary}`);
				return {
					isError: false,
					content: `curios this writer has:\n${lines.join("\n")}`,
					details: { count: index.length },
				};
			}

			const known = CURIOS.find((curio) => curio.id === requested);
			if (known === undefined) {
				return {
					isError: true,
					content: `there is no curio called "${requested}" — the curios are: ${CURIOS.map((curio) => curio.id).join(", ")}`,
				};
			}

			const limit = typeof args.limit === "number" ? args.limit : undefined;
			const content = await curios.read(known.id, limit);
			if (content === null) {
				return {
					isError: false,
					content: `this writer's ${known.name.toLowerCase()} is empty`,
				};
			}
			return {
				isError: false,
				content: `${known.name}:\n${content}`,
				details: { curio: known.id },
			};
		},
	});
}

/**
 * `read_my_recent_posts` — so the model hears the writer's voice instead of being
 * told to have one.
 */
export function createReadRecentPostsTool(posts: readonly RecentPost[]): Tool {
	return defineTool({
		name: "read_my_recent_posts",
		description:
			"Read short excerpts from this writer's own recently published posts, so what you write matches how they actually sound.",
		parameters: NO_PARAMETERS,
		safeToRepeat: true,
		maxResultBytes: READ_RECENT_POSTS_BYTES,
		async execute(_args, _ctx: ToolContext<FiresideState>) {
			if (posts.length === 0) {
				return {
					isError: false,
					content:
						"this writer has no published posts yet — their voice is only in the conversation and the draft",
				};
			}
			const content = posts
				.slice(0, 3)
				.map((post, index) => `${index + 1}. "${post.title}"\n${post.excerpt.trim()}`)
				.join("\n\n");
			return { isError: false, content, details: { count: Math.min(posts.length, 3) } };
		},
	});
}

/** `append_blocks` — add to the end of the page. */
export function createAppendBlocksTool(): Tool {
	return defineTool({
		name: "append_blocks",
		description:
			"Add one or more paragraphs or blocks to the end of the draft. Separate multiple blocks with blank lines.",
		parameters: APPEND_INPUT,
		async execute(args, ctx: ToolContext<FiresideState>) {
			const before = splitBlocks(ctx.state.draft).length;
			const result = appendBlocks(ctx.state.draft, args.markdown);
			if (!result.ok) return { isError: true, content: result.message };

			const added = result.blocks.length - before;
			const place = before === 0 ? "to the blank page" : "to the end of the page";
			return {
				isError: false,
				content: `added ${blockCount(added)} ${place} (${rangeText(before + 1, result.blocks.length)}); the page now has ${blockCount(result.blocks.length)}`,
				details: { key: ctx.callKey, blocks: result.blocks },
			};
		},
		apply(state, _args, outcome) {
			return applyBlocks(state, outcome);
		},
	});
}

/** `insert_blocks` — place something between existing blocks. */
export function createInsertBlocksTool(): Tool {
	return defineTool({
		name: "insert_blocks",
		description:
			"Insert one or more blocks after a numbered block. Use after: 0 to put them at the very top of the page.",
		parameters: INSERT_INPUT,
		async execute(args, ctx: ToolContext<FiresideState>) {
			const result = insertBlocks(ctx.state.draft, args.after, args.markdown);
			if (!result.ok) return { isError: true, content: result.message };

			const added = splitBlocks(args.markdown).length;
			const first = args.after + 1;
			const place = args.after === 0 ? "at the top" : `after block ${args.after}`;
			return {
				isError: false,
				content: `inserted ${blockCount(added)} ${place} (${rangeText(first, first + added - 1)}); the page now has ${blockCount(result.blocks.length)}. Blocks after the insertion have shifted down`,
				details: { key: ctx.callKey, blocks: result.blocks },
			};
		},
		apply(state, _args, outcome) {
			return applyBlocks(state, outcome);
		},
	});
}

/** `replace_block` — rewrite one block in place. */
export function createReplaceBlockTool(): Tool {
	return defineTool({
		name: "replace_block",
		description:
			"Replace one numbered block with new text. The replacement may be several blocks separated by blank lines. Use this to revise a paragraph rather than rewriting the whole page.",
		parameters: REPLACE_INPUT,
		async execute(args, ctx: ToolContext<FiresideState>) {
			const replacement = splitBlocks(args.markdown).length;
			const result = replaceBlock(ctx.state.draft, args.block, args.markdown);
			if (!result.ok) return { isError: true, content: result.message };

			return {
				isError: false,
				content: `replaced block ${args.block} with ${blockCount(replacement)}; the page now has ${blockCount(result.blocks.length)}. Blocks after it have shifted`,
				details: { key: ctx.callKey, blocks: result.blocks },
			};
		},
		apply(state, _args, outcome) {
			return applyBlocks(state, outcome);
		},
	});
}

/** `delete_block` — remove one block. */
export function createDeleteBlockTool(): Tool {
	return defineTool({
		name: "delete_block",
		description: "Remove one numbered block from the page.",
		parameters: DELETE_INPUT,
		async execute(args, ctx: ToolContext<FiresideState>) {
			const result = deleteBlock(ctx.state.draft, args.block);
			if (!result.ok) return { isError: true, content: result.message };

			return {
				isError: false,
				content: `deleted block ${args.block}; the page now has ${blockCount(result.blocks.length)}. Blocks after it have shifted`,
				details: { key: ctx.callKey, blocks: result.blocks },
			};
		},
		apply(state, _args, outcome) {
			return applyBlocks(state, outcome);
		},
	});
}

/**
 * `add_vine` — a margin note about a sentence, not part of the post.
 *
 * The model quotes a phrase from the current page; the tool resolves it to the
 * editor's own `paragraph:N` anchor. A phrase that is not on the page is refused
 * with what is, so the model can correct itself instead of anchoring a note to
 * nothing.
 */
export function createAddVineTool(): Tool {
	return defineTool({
		name: "add_vine",
		description:
			"Add a margin note (vine) beside a paragraph, for asides the writer offers — a thought about a line rather than part of the post. Quote a phrase from the current draft and give the short note. The note lands in the margin, not in the body.",
		parameters: VINE_INPUT,
		async execute(args, ctx: ToolContext<FiresideState>) {
			const { draft, vines } = ctx.state;

			if (vines.length >= MAX_VINES_PER_RUN) {
				return {
					isError: true,
					content: `this turn already has ${MAX_VINES_PER_RUN} margin notes — put any further thought in the draft itself or leave it for the next turn`,
				};
			}

			const paragraphs = topLevelParagraphs(draft);
			if (paragraphs.length === 0) {
				return {
					isError: true,
					content:
						"there are no prose paragraphs on the page to hang a margin note beside yet — write the paragraph first, then add the note",
				};
			}

			const match = findParagraph(paragraphs, args.quote);
			if (match === undefined) {
				const openers = paragraphs
					.slice(0, 3)
					.map((paragraph, index) => `paragraph ${index + 1}: "${paragraph.slice(0, 60)}…"`)
					.join("; ");
				return {
					isError: true,
					content: `"${args.quote.slice(0, 80)}" is not in the draft. Quote a phrase from the paragraph the note is about. The draft opens with ${openers}`,
				};
			}

			const text = args.text.trim();
			if (text === "") return { isError: true, content: "a margin note needs some text" };

			if (vines.some((vine) => vine.anchor === match.anchor && vine.text === text)) {
				return {
					isError: false,
					content: `that margin note is already beside ${match.anchor}`,
				};
			}

			const number = match.anchor.split(":")[1] ?? "?";
			return {
				isError: false,
				content: `margin note added beside paragraph ${number}`,
				details: { key: ctx.callKey, anchor: match.anchor, text },
			};
		},
		apply(state, _args, outcome) {
			const details = detailsOf(outcome);
			const key = keyOf(outcome);
			if (alreadyApplied(state, key)) return state;

			const anchor = typeof details.anchor === "string" ? details.anchor : undefined;
			const text = typeof details.text === "string" ? details.text : undefined;
			if (anchor === undefined || text === undefined) return state;
			if (state.vines.some((vine) => vine.anchor === anchor && vine.text === text)) {
				return { ...state, applied: withApplied(state, key) };
			}

			return {
				...state,
				vines: [...state.vines, { anchor, text }],
				applied: withApplied(state, key),
			};
		},
	});
}

/** `set_title` — name the post, when the writer does. */
export function createSetTitleTool(): Tool {
	return defineTool({
		name: "set_title",
		description:
			"Set the post's title. Use this only when the writer names the post or asks for a title.",
		parameters: TITLE_INPUT,
		async execute(args, ctx: ToolContext<FiresideState>) {
			const title = args.title.trim();
			if (title === "") return { isError: true, content: "a title cannot be empty" };
			if (title === ctx.state.title.trim()) {
				return { isError: false, content: `the post is already titled "${title}"` };
			}
			return {
				isError: false,
				content: `set the post title to "${title}"`,
				details: { key: ctx.callKey, title },
			};
		},
		apply(state, _args, outcome) {
			const key = keyOf(outcome);
			if (alreadyApplied(state, key)) return state;
			const title = detailsOf(outcome).title;
			if (typeof title !== "string") return state;
			return { ...state, title, applied: withApplied(state, key) };
		},
	});
}
