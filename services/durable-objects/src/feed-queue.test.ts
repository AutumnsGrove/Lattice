/**
 * The feed's fan-out (#1548).
 *
 * A published post arrives on the queue and must reach the FeedDO of everyone
 * subscribed to that grove — `subscriptions`, the same list that decides who gets
 * the digest, not Meadow's old `friends` list.
 */

import { describe, expect, it, vi } from "vitest";
import worker from "./index";

interface Subscriber {
	user_id: string;
}

function makeEnv(options: {
	subscribers?: Subscriber[];
	tenant?: { id: string; subdomain: string; display_name: string } | null;
	ingestStatus?: number;
}) {
	const ingested: { user: string; body: unknown }[] = [];
	const queued: unknown[] = [];

	const tenant =
		options.tenant === undefined
			? { id: "tenant-1", subdomain: "dantedino", display_name: "Dante's Grove" }
			: options.tenant;

	const env = {
		DB: {
			prepare: vi.fn(() => ({
				bind: vi.fn(() => ({
					first: async () => tenant,
					all: async () => ({ results: options.subscribers ?? [] }),
				})),
			})),
		},
		FEED: {
			idFromName: (name: string) => name,
			get: (id: string) => ({
				fetch: vi.fn(async (_request: Request, init?: RequestInit) => {
					ingested.push({
						user: id.replace("feed:", ""),
						body: init ? undefined : undefined,
					});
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

function makeBatch(body: unknown, attempts = 1) {
	const state = { acked: 0, retried: 0 };
	const batch = {
		queue: "grove-feed-events",
		messages: [
			{
				id: "msg-1",
				timestamp: new Date(),
				attempts,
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

const PUBLISHED = {
	type: "post.published",
	payload: {
		tenantId: "tenant-1",
		slug: "a-new-post",
		title: "A New Post",
		excerpt: "An excerpt",
		image: null,
		publishedAt: 1_700_000_000,
	},
	timestamp: new Date().toISOString(),
};

describe("feed queue consumer", () => {
	it("delivers to every subscriber of the grove", async () => {
		const { env, ingested } = makeEnv({
			subscribers: [{ user_id: "user-1" }, { user_id: "user-2" }],
		});
		const { batch, state } = makeBatch(PUBLISHED);

		await worker.queue(batch as never, env as never);

		expect(ingested.map((entry) => entry.user).sort()).toEqual(["user-1", "user-2"]);
		expect(state.acked).toBe(1);
		expect(state.retried).toBe(0);
	});

	it("acks a message it does not understand instead of retrying forever", async () => {
		const { env, ingested } = makeEnv({ subscribers: [{ user_id: "user-1" }] });
		const { batch, state } = makeBatch({ type: "something.else", payload: {}, timestamp: "" });

		await worker.queue(batch as never, env as never);

		expect(ingested).toHaveLength(0);
		expect(state.acked).toBe(1);
	});

	it("acks when the grove has gone, rather than retrying a tenant that is not there", async () => {
		const { env, ingested } = makeEnv({ tenant: null });
		const { batch, state } = makeBatch(PUBLISHED);

		await worker.queue(batch as never, env as never);

		expect(ingested).toHaveLength(0);
		expect(state.acked).toBe(1);
	});

	it("acks when nobody is subscribed", async () => {
		const { env } = makeEnv({ subscribers: [] });
		const { batch, state } = makeBatch(PUBLISHED);

		await worker.queue(batch as never, env as never);

		expect(state.acked).toBe(1);
		expect(state.retried).toBe(0);
	});

	it("retries the message when a delivery fails, so nobody is silently skipped", async () => {
		const { env } = makeEnv({
			subscribers: [{ user_id: "user-1" }],
			ingestStatus: 500,
		});
		const { batch, state } = makeBatch(PUBLISHED);

		await worker.queue(batch as never, env as never);

		expect(state.retried).toBe(1);
		expect(state.acked).toBe(0);
	});

	it("queues a continuation when a grove has more subscribers than one batch", async () => {
		// 201 subscribers: 200 in this message, one left for the continuation.
		const subscribers = Array.from({ length: 201 }, (_, i) => ({ user_id: `user-${i}` }));
		const { env, queued } = makeEnv({ subscribers });
		const { batch, state } = makeBatch(PUBLISHED);

		await worker.queue(batch as never, env as never);

		expect(queued).toHaveLength(1);
		const continuation = queued[0] as { payload: { _offset: number } };
		expect(continuation.payload._offset).toBe(200);
		expect(state.acked).toBe(1);
	});
});
