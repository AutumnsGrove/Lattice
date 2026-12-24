/**
 * Feed events — telling the following feed that a post exists (#1548).
 *
 * The digest and the feed answer the same question from the same place: a post was
 * first published, and the people subscribed to that grove should hear about it.
 * This is the feed's half, kept beside `queueDigestPost` so a future publish path
 * cannot remember one and forget the other.
 *
 * The message shape lives here because two sides read it: Aspen produces, the
 * durable-objects consumer fans it out to each subscriber's FeedDO.
 */

/** What the producer puts on the queue. */
export interface FeedPostEvent {
	tenantId: string;
	slug: string;
	title: string;
	excerpt?: string | null;
	image?: string | null;
	/** Unix seconds, matching `posts.published_at`. */
	publishedAt: number;
}

/** The envelope the consumer switches on. */
export interface FeedQueueMessage {
	type: "post.published";
	payload: FeedPostEvent;
	timestamp: string;
}

/**
 * Send a published post to the feed queue.
 *
 * Never throws, for the same reason `queueDigestPost` never throws: it runs after
 * the post is already written, and a missing feed entry is better than a failed
 * publish. A deployment without the queue binding — a local stack, a preview —
 * simply has no feed.
 *
 * Returns whether the message was handed to the queue.
 */
export async function queueFeedPost(
	queue: Queue | undefined,
	post: FeedPostEvent,
): Promise<boolean> {
	if (!queue) return false;

	try {
		const message: FeedQueueMessage = {
			type: "post.published",
			payload: post,
			timestamp: new Date().toISOString(),
		};
		await queue.send(message);
		return true;
	} catch (err) {
		console.error("[Feed] Could not queue a published post:", err);
		return false;
	}
}
