/**
 * The feed's producer side (#1548).
 *
 * Two things matter here: the message the consumer will read, and the promise that
 * a broken queue never fails a publish.
 */

import { describe, expect, it, vi } from "vitest";
import { queueFeedPost, type FeedQueueMessage } from "./feed";

const POST = {
	tenantId: "tenant-1",
	slug: "a-new-post",
	title: "A New Post",
	excerpt: "An excerpt",
	image: null,
	publishedAt: 1_700_000_000,
};

function fakeQueue() {
	const sent: FeedQueueMessage[] = [];
	return {
		sent,
		queue: {
			send: vi.fn(async (message: FeedQueueMessage) => {
				sent.push(message);
			}),
		} as unknown as Queue,
	};
}

describe("queueFeedPost", () => {
	it("sends a post.published message the consumer can switch on", async () => {
		const { queue, sent } = fakeQueue();

		const queued = await queueFeedPost(queue, POST);

		expect(queued).toBe(true);
		expect(sent).toHaveLength(1);
		expect(sent[0].type).toBe("post.published");
		expect(sent[0].payload).toEqual(POST);
		expect(Number.isNaN(Date.parse(sent[0].timestamp))).toBe(false);
	});

	it("does nothing when the deployment has no queue", async () => {
		// A local stack or a preview has no queue; that is not an error.
		expect(await queueFeedPost(undefined, POST)).toBe(false);
	});

	it("never throws — a broken queue cannot fail a publish", async () => {
		const queue = {
			send: vi.fn(async () => {
				throw new Error("queue unavailable");
			}),
		} as unknown as Queue;

		await expect(queueFeedPost(queue, POST)).resolves.toBe(false);
	});
});
