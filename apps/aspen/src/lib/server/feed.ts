/**
 * Reaching a reader's FeedDO (#1548).
 *
 * One DO per reader, keyed the same way the queue consumer keys it —
 * `feed:{user_id}` — so a post fanned out by the consumer lands in the same object
 * these routes read.
 */

interface FeedBindings {
	FEED?: DurableObjectNamespace;
}

/**
 * The DO for this reader, or null when the deployment has no feed binding (a
 * local stack without it). Callers turn null into a 503 rather than a crash.
 */
export function feedFor(env: FeedBindings | undefined, userId: string): DurableObjectStub | null {
	if (!env?.FEED) return null;
	return env.FEED.get(env.FEED.idFromName(`feed:${userId}`));
}

/**
 * Pass a request through to the DO and hand its answer back untouched.
 *
 * The DO owns the shapes — cursors, limits, unread counts — so the route layer
 * must not reinterpret them.
 */
export async function askFeed(
	feed: DurableObjectStub,
	path: string,
	init?: RequestInit,
): Promise<Response> {
	const response = await feed.fetch(new Request(`http://feed${path}`, init));

	return new Response(response.body, {
		status: response.status,
		headers: {
			"content-type": response.headers.get("content-type") ?? "application/json",
			// A feed is per-reader and changes as posts land.
			"cache-control": "private, no-store",
		},
	});
}
