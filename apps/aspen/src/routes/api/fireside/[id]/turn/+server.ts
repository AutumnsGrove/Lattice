/**
 * POST /api/fireside/[id]/turn — the writer says something, Wisp works the page
 * and answers.
 *
 * The order matters, and each step is there because of one:
 *
 * 1. The session is loaded tenant- **and writer**-scoped; missing → `404`.
 * 2. The writer's message is validated *before* anything is spent: empty and
 *    over-2,000-character messages are refused, because a refusal after a paid
 *    call is a refusal that cost money.
 * 3. It is appended, then the conversation so far is rendered **from the database**
 *    for the run. The request body never supplies history — that is the
 *    fabrication surface the old design had.
 * 4. The run happens on the writer's own key, in a real loop: read the page, edit
 *    blocks, leave margin notes, then answer in prose. Its usage is added to the
 *    session.
 * 5. Wisp's reply is appended and returned, along with the page as the tools left
 *    it.
 *
 * The answer is streamed as NDJSON so the panel can show what Wisp is doing while
 * it does it — `tool` start/end events from Lyra's own loop, then one `done` event
 * carrying the reply, the edited draft, any margin notes, and the title. The panel
 * still falls back to the `done` event alone if it cannot read the stream.
 *
 * If the run fails, the writer's message stays and Wisp's reply does not: they did
 * say it, and nothing answered. The panel shows that honestly rather than pretending
 * the turn never happened.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { runTask } from "@autumnsgrove/lyra";
import { memoryStorage } from "@autumnsgrove/lyra/memory";
import { createLumenModelSlot } from "@autumnsgrove/lyra-lumen";
import {
	createTenantSecretsSlot,
	MISSING_AI_KEY_MESSAGE,
	resolveOpenRouterKey,
} from "@autumnsgrove/lyra-lumen/secrets";
import {
	API_ERRORS,
	ARBOR_ERRORS,
	logGroveError,
	throwGroveError,
} from "@autumnsgrove/lattice/errors";
import { requireFireside } from "#lib/server/fireside/guard.js";
import {
	addUsage,
	appendMessage,
	listMessages,
	loadOwnedSession,
	renderTranscript,
	withCurrentMessage,
} from "#lib/server/fireside/session.js";
import { createFiresideTurnRecipe } from "#lib/server/fireside/recipes.js";
import { createCurioLibrary } from "#lib/server/fireside/curios.js";
import { createPageLibrary } from "#lib/server/fireside/pages.js";
import { recentPostsFor } from "#lib/server/fireside/recent-posts.js";
import type { FiresideState, FiresideVine } from "#lib/server/fireside/tools.js";
import { env as cloudflareEnv } from "cloudflare:workers";

/**
 * The spec's ceiling. Longer than this is not a message, it is a paste.
 * (Not exported: SvelteKit treats a route module's exports as endpoints.)
 */
const MAX_MESSAGE_CHARS = 2_000;

/** Tool names whose results are page-sized — never summarised back to the client. */
const READ_TOOLS = new Set(["read_draft", "read_page", "read_curio", "read_my_recent_posts"]);

interface ActivityEntry {
	name: string;
	ok: boolean;
	summary?: string;
}

/** One NDJSON line. */
function encodeEvent(event: unknown): Uint8Array {
	return new TextEncoder().encode(`${JSON.stringify(event)}\n`);
}

export const POST: RequestHandler = async (event) => {
	const { db, tenantId, userId } = await requireFireside(event);
	const sessionId = event.params.id;
	const env = cloudflareEnv;

	const session = await loadOwnedSession(db, tenantId, userId, sessionId);
	if (!session) {
		throwGroveError(404, API_ERRORS.RESOURCE_NOT_FOUND, "Fireside");
	}

	let body: { message?: unknown; draft?: unknown; title?: unknown };
	try {
		body = (await event.request.json()) as typeof body;
	} catch {
		throwGroveError(400, API_ERRORS.INVALID_REQUEST_BODY, "Fireside");
	}

	const text = typeof body.message === "string" ? body.message.trim() : "";
	if (text === "") {
		throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "Fireside", {
			detail: "a turn needs a message",
		});
	}
	if (text.length > MAX_MESSAGE_CHARS) {
		throwGroveError(400, API_ERRORS.CONTENT_TOO_LARGE, "Fireside", {
			detail: `messages are limited to ${MAX_MESSAGE_CHARS} characters`,
		});
	}

	// The editor's words and title, for the tools. Optional: a blank page is normal.
	const draft = typeof body.draft === "string" ? body.draft : "";
	const title = typeof body.title === "string" ? body.title : "";
	const messages = await listMessages(db, tenantId, sessionId);

	/**
	 * A turn that never got answered leaves the writer's sentence as the last message
	 * — that is the point of keeping it. Retrying should try again, not say it a
	 * second time: duplicates would print the same words twice in a published
	 * transcript.
	 *
	 * A deliberate repeat is not this case: it would follow Wisp's reply.
	 */
	const unanswered = messages[messages.length - 1];
	const alreadySaid = unanswered?.role === "user" && unanswered.content.trim() === text;

	if (!alreadySaid) {
		await appendMessage(db, {
			id: crypto.randomUUID(),
			sessionId,
			tenantId,
			role: "user",
			content: text,
		});
	}

	// The list above was read before the append, so the writer's newest line has to
	// be added to what the model sees — otherwise it answers the page, not them.
	const history = renderTranscript(withCurrentMessage(messages, text));

	if (!env?.GROVE_KEK) {
		throwGroveError(500, ARBOR_ERRORS.DB_NOT_AVAILABLE, "Fireside", {
			detail: "GROVE_KEK is not configured, so no AI key can be read",
		});
	}

	const aiKey = await resolveOpenRouterKey(
		createTenantSecretsSlot({ db, kek: env.GROVE_KEK, tenantId }).get,
	).catch((cause) => {
		logGroveError("Fireside", ARBOR_ERRORS.DB_NOT_AVAILABLE, {
			detail: "the AI key could not be read",
			cause,
		});
		return undefined;
	});

	if (!aiKey) {
		// A configuration the writer can fix, so it is a body they can act on rather
		// than an error page. `MISSING_AI_KEY_MESSAGE` names Settings → AI.
		return json(
			{ error: "openrouter_key_missing", message: MISSING_AI_KEY_MESSAGE },
			{ status: 400 },
		);
	}

	const lumen = env.LUMEN;
	const lumenKey = env.LUMEN_API_KEY;
	if (!lumen || !lumenKey) {
		throwGroveError(500, API_ERRORS.AI_SERVICE_NOT_CONFIGURED, "Fireside");
	}

	const recipe = createFiresideTurnRecipe({
		draft,
		title,
		recentPosts: await recentPostsFor(db, tenantId),
		// Pages and galleries read from the engine DB; guestbook, polls and timeline
		// from CURIO_DB. Both are tenant-scoped and bounded inside their readers.
		pages: createPageLibrary(db, tenantId),
		curios: createCurioLibrary({ engine: db, curios: env.CURIO_DB }, tenantId),
	});

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (payload: unknown) => controller.enqueue(encodeEvent(payload));
			const activity: ActivityEntry[] = [];

			try {
				// `RunResult` carries usage and state, not the words — the reply is
				// whatever the last assistant message said.
				let reply: string | undefined;
				const result = await runTask({
					runId: crypto.randomUUID(),
					task: recipe.name,
					host: "aspen",
					input: text,
					inputValue: { draft, title, history } as never,
					setup: recipe.setup,
					system: recipe.instructions,
					tools: recipe.tools,
					model: createLumenModelSlot({
						baseUrl: "https://grove-lumen",
						fetcher: lumen,
						apiKey: lumenKey,
						tenantId,
						tenantApiKey: aiKey.key,
					}),
					storage: memoryStorage(),
					clock: workerClock,
					ids: { next: (prefix) => `${prefix}_${crypto.randomUUID()}` },
					limits: recipe.limits,
					compaction: recipe.compaction,
					// The recipe says how its run ends; the run has to be told. Without
					// this the turn's prose would read as "stopped without finishing".
					ending: recipe.ending,
					stuck: recipe.stuck,
					signal: event.request.signal,
					onEvent: (runEvent) => {
						if (runEvent.type === "message_end" && runEvent.text.trim() !== "") {
							reply = runEvent.text;
							return;
						}
						if (runEvent.type === "tool_start") {
							send({ type: "tool", phase: "start", name: runEvent.name });
							return;
						}
						if (runEvent.type === "tool_end") {
							const summary =
								!runEvent.isError && READ_TOOLS.has(runEvent.name)
									? undefined
									: runEvent.content.trim().slice(0, 200);
							const entry: ActivityEntry = {
								name: runEvent.name,
								ok: !runEvent.isError,
								...(summary ? { summary } : {}),
							};
							activity.push(entry);
							send({ type: "tool", phase: "end", ...entry });
						}
					},
				});

				await addUsage(db, sessionId, {
					turns: result.turns,
					inputTokens: result.usage.inputTokens,
					outputTokens: result.usage.outputTokens,
					costUsd: result.usage.cost?.amount ?? 0,
				});

				const state = result.state as FiresideState | undefined;
				const finalDraft = state?.draft ?? draft;
				const finalTitle = state?.title ?? title;
				const vines: FiresideVine[] = state?.vines ?? [];
				const edited = finalDraft !== draft || finalTitle !== title || vines.length > 0;

				if (result.reason !== "done" || (reply === undefined && !edited)) {
					logGroveError("Fireside", API_ERRORS.AI_SERVICE_NOT_CONFIGURED, {
						detail: `the turn did not finish: ${result.reason}`,
						parked: result.parkedReason,
					});
					send({
						type: "error",
						code: "turn_failed",
						message: "Wisp could not answer that one. Your message is saved — try again.",
					});
					return;
				}

				// A run whose model finished after editing without a closing sentence
				// still did the work; say so in plain words rather than failing the turn.
				const finalReply = reply ?? "Updated the draft.";

				// The run is paid for, so a reply that cannot be stored is still a reply
				// the writer gets. The row is capped at 8,000 characters by the schema.
				let persisted = true;
				try {
					await appendMessage(db, {
						id: crypto.randomUUID(),
						sessionId,
						tenantId,
						role: "wisp",
						content: finalReply,
					});
				} catch (cause) {
					persisted = false;
					logGroveError("Fireside", ARBOR_ERRORS.DB_NOT_AVAILABLE, {
						detail: "the reply could not be stored; returning it anyway",
						cause,
					});
				}

				send({
					type: "done",
					reply: finalReply,
					draft: finalDraft,
					title: finalTitle,
					vines,
					edited,
					activity,
					turns: result.turns,
					persisted,
				});
			} catch (cause) {
				logGroveError("Fireside", API_ERRORS.AI_SERVICE_NOT_CONFIGURED, {
					detail: "the turn failed while streaming",
					cause,
				});
				send({
					type: "error",
					code: "turn_failed",
					message: "Wisp could not answer that one. Your message is saved — try again.",
				});
			} finally {
				controller.close();
			}
		},
	});

	return new Response(stream, {
		status: 200,
		headers: {
			"content-type": "application/x-ndjson; charset=utf-8",
			"cache-control": "no-cache, no-transform",
		},
	});
};

/** A worker has no fake clock; a turn simply takes as long as it takes. */
const workerClock = {
	now: () => Date.now(),
	sleep: (ms: number, signal?: AbortSignal) =>
		new Promise<void>((resolve, reject) => {
			const timer = setTimeout(resolve, ms);
			signal?.addEventListener("abort", () => {
				clearTimeout(timer);
				reject(new Error("aborted"));
			});
		}),
};
