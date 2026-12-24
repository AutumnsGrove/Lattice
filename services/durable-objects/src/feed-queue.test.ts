/**
 * The feed's fan-out (#1548).
 *
 * A published post arrives on the queue and must reach the FeedDO of everyone
 * subscribed to that grove — `subscriptions`, the same list that decides who gets
 * the digest, not Meadow's old `friends` list.
 *
 * The fake D1 pages by keyset the way the real query does, so a test can tell
 * "every subscriber got it exactly once" from "the page boundary moved".
 */

import { describe, expect, it, vi } from "vitest";
import worker from "./index";

interface Subscriber {
	id: string;
	user_id: string;
}

/** Ids sort the way the query expects: lexicographically, and stable. */
function subscribers(count: number): Subscriber[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `sub-${String(i).padStart(3, "0")}`,
		user_id: `user-${i}`,
	}));
}

function makeEnv(options: {
	subscribers?: Subscriber[];
	tenant?: { id: string; subdomain: string; display_name: string } | null;
	ingestStatus?: number;
}) {
	const ingested: string[] = [];
	const queued: unknown[] = [];
	const rows = options.subscribers ?? [];

	const tenant =
		options.tenant === undefined
			? { id: "tenant-1", subdomain: "dantedino", display_name: "Dante's Grove" }
			: options.tenant;

	const env = {
		DB: {
			prepare: vi.fn(() => ({
				bind: vi.fn((_tenantId: string, after: string, limit: number) => ({
					first: async () => tenant,
					all: async () => ({
						results: rows
							.filter((row) => row.id > after)
							.sort((a, b) => a.id.localeCompare(b.id))
							.slice(0, limit),
					}),
				})),
			})),
		},
		FEED: {
			idFromName: (name: string) => name,
			get: (id: string) => ({
				fetch: vi.fn(async () => {
					ingested.push(id.replace("feed:", ""));
					return new Response(null, { status: options.ingestStatus ?? 200 });
				}),
			}),
		},
		FEED_QUEUE: {
			send: vi.fn(async (message: unknown) => {
				queued.push(message);
			}),
		},
	};

	return { env, ingested, queued };
}

function makeBatch(body: unknown) {
	const state = { acked: 0, retried: 0 };
	const batch = {
		queue: "grove-feed-events",
		messages: [
			{
				id: "msg-1",
				timestamp: new Date(),
				attempts: 1,
				body,
				ack: () => {
					state.acked++;
				},
				retry: () => {
					state.retried++;
				},
			},
		],
	};
	return { batch, state };
}

function publishedMessage(after?: string) {
	return {
		type: "post.published",
		payload: {
			tenantId: "tenant-1",
			slug: "a-new-post",
			title: "A New Post",
			excerpt: "An excerpt",
			image: null,
			publishedAt: 1_700_000_000,
			...(after ? { _after: after } : {}),
		},
		timestamp: new Date().toISOString(),
	};
}

describe("feed queue consumer", () => {
	it("delivers to every subscriber of the grove", async () => {
		const { env, ingested } = makeEnv({ subscribers: subscribers(3) });
		const { batch, state } = makeBatch(publishedMessage());

		await worker.queue(batch as never, env as never);

		expect(ingested.sort()).toEqual(["user-0", "user-1", "user-2"]);
		expect(state.acked).toBe(1);
		expect(state.retried).toBe(0);
	});

	it("acks a message it does not understand instead of retrying forever", async () => {
		const { env, ingested } = makeEnv({ subscribers: subscribers(1) });
		const { batch, state } = makeBatch({ type: "something.else", payload: {}, timestamp: "" });

		await worker.queue(batch as never, env as never);

		expect(ingested).toHaveLength(0);
		expect(state.acked).toBe(1);
	});

	it("acks when the grove has gone, rather than retrying a tenant that is not there", async () => {
		const { env, ingested } = makeEnv({ tenant: null });
		const { batch, state } = makeBatch(publishedMessage());

		await worker.queue(batch as never, env as never);

		expect(ingested).toHaveLength(0);
		expect(state.acked).toBe(1);
	});

	it("acks when nobody is subscribed", async () => {
		const { env } = makeEnv({ subscribers: [] });
		const { batch, state } = makeBatch(publishedMessage());

		await worker.queue(batch as never, env as never);

		expect(state.acked).toBe(1);
		expect(state.retried).toBe(0);
	});

	it("retries the message when a delivery fails, so nobody is silently skipped", async () => {
		const { env } = makeEnv({ subscribers: subscribers(1), ingestStatus: 500 });
		const { batch, state } = makeBatch(publishedMessage());

		await worker.queue(batch as never, env as never);

		expect(state.retried).toBe(1);
		expect(state.acked).toBe(0);
	});

	it("queues a continuation that carries the last id it delivered", async () => {
		// 201 subscribers: 200 in this message, one left for the continuation.
		const { env, queued } = makeEnv({ subscribers: subscribers(201) });
		const { batch, state } = makeBatch(publishedMessage());

		await worker.queue(batch as never, env as never);

		expect(queued).toHaveLength(1);
		const continuation = queued[0] as { payload: { _after: string } };
		// The cursor is the id of the last row in this page, not a count.
		expect(continuation.payload._after).toBe("sub-199");
		expect(state.acked).toBe(1);
	});

	it("resumes from the cursor, so the next page starts where this one stopped", async () => {
		const { env, ingested } = makeEnv({ subscribers: subscribers(201) });
		const { batch } = makeBatch(publishedMessage("sub-199"));

		await worker.queue(batch as never, env as never);

		expect(ingested).toEqual(["user-200"]);
	});

	it("does not queue a continuation when a delivery failed, so retries cannot fork", async () => {
		// The critical review finding: sending the continuation before the failure
		// check meant every retry queued another chain, fanning later pages out
		// several times over.
		const { env, queued } = makeEnv({
			subscribers: subscribers(201),
			ingestStatus: 500,
		});
		const { batch, state } = makeBatch(publishedMessage());

		await worker.queue(batch as never, env as never);

		expect(queued).toHaveLength(0);
		expect(state.retried).toBe(1);
		expect(state.acked).toBe(0);
	});
});
