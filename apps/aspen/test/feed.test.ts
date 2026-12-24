import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, json, request, signIn, tenantIdFor } from "./harness";

/**
 * The following feed's API (#1548).
 *
 * The real FeedDO runs in this pool, so these exercise the whole path: a post
 * ingested the way the queue consumer ingests it, then read back through the route
 * a reader's Lantern will call.
 */

const READER_EMAIL = "reader@example.test";
const AUTHOR_EMAIL = "author@example.test";

function readerSession(userId: string) {
	return signIn(undefined, { id: userId, email: READER_EMAIL });
}

/** Aspen validates CSRF on every API route, and fails closed without an origin. */
function apiHeaders(): Record<string, string> {
	return { origin: "https://midnight-bloom.grove.place" };
}

/** Ingest a post into a reader's feed the way the queue consumer does. */
async function ingest(
	userId: string,
	post: {
		tenantId: string;
		tenantName?: string;
		tenantSubdomain?: string;
		postSlug: string;
		postTitle: string;
		publishedAt?: number;
	},
) {
	if (!env.FEED) throw new Error("FEED binding missing in the test pool");
	const feed = env.FEED.get(env.FEED.idFromName(`feed:${userId}`));
	const response = await feed.fetch(
		new Request("http://do/ingest", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				tenantName: "Dante's Grove",
				tenantSubdomain: "dantedino",
				postExcerpt: null,
				postImage: null,
				publishedAt: Math.floor(Date.now() / 1000),
				...post,
			}),
		}),
	);
	expect(response.status).toBe(200);
}

describe("GET /api/feed", () => {
	it("returns the posts fanned out to this reader", async () => {
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await readerSession(userId);
		await ingest(userId, {
			tenantId: "tenant-a",
			postSlug: "a-post",
			postTitle: "A Post About Moss",
		});

		const response = await json<{ items: { post_title: string }[] }>("/api/feed", {
			cookie,
			headers: apiHeaders(),
		});

		expect(response.status).toBe(200);
		expect(response.body.items.map((item) => item.post_title)).toEqual(["A Post About Moss"]);
	});

	it("gives one reader nothing of another's", async () => {
		const mine = `user-${crypto.randomUUID().slice(0, 8)}`;
		const theirs = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await readerSession(mine);
		await ingest(theirs, { tenantId: "tenant-b", postSlug: "not-mine", postTitle: "Not Mine" });

		const response = await json<{ items: unknown[] }>("/api/feed", {
			cookie,
			headers: apiHeaders(),
		});

		expect(response.body.items).toEqual([]);
	});

	it("needs a reader", async () => {
		const response = await request("/api/feed", { headers: apiHeaders() });

		expect(response.status).toBe(401);
	});
});

describe("unread", () => {
	it("counts what arrived, then resets when the reader looks", async () => {
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await readerSession(userId);
		await ingest(userId, { tenantId: "tenant-a", postSlug: "one", postTitle: "One" });

		const before = await json<{ unreadCount: number }>("/api/feed/unread", {
			cookie,
			headers: apiHeaders(),
		});
		expect(before.body.unreadCount).toBeGreaterThan(0);

		const marked = await request("/api/feed/mark-read", {
			cookie,
			method: "POST",
			headers: { ...apiHeaders(), "content-type": "application/json" },
			body: "{}",
		});
		expect(marked.status).toBe(200);

		const after = await json<{ unreadCount: number }>("/api/feed/unread", {
			cookie,
			headers: apiHeaders(),
		});
		expect(after.body.unreadCount).toBe(0);
	});
});

describe("DELETE /api/feed/[tenantId] — unfollow", () => {
	it("stops the email and takes the grove out of the feed", async () => {
		const tenant = await createTenant({ ownerEmail: AUTHOR_EMAIL });
		const tenantId = await tenantIdFor(tenant);
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await readerSession(userId);

		// Subscribed by email, and the grove's post is in the feed.
		await env.DB.prepare(
			`INSERT INTO subscriptions (id, user_id, target_tenant_id, email, timezone)
			 VALUES (?, ?, ?, ?, 'Europe/London')`,
		)
			.bind(`sub-${userId}`, userId, tenantId, READER_EMAIL)
			.run();
		await ingest(userId, { tenantId, postSlug: "a-post", postTitle: "A Post" });

		const response = await json<{ success: boolean; removed: boolean }>(`/api/feed/${tenantId}`, {
			cookie,
			method: "DELETE",
			headers: { origin: "https://midnight-bloom.grove.place" },
		});

		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ success: true, following: false, removed: true });

		// The email stops…
		const subscription = await env.DB.prepare(
			`SELECT 1 FROM subscriptions WHERE user_id = ? AND target_tenant_id = ?`,
		)
			.bind(userId, tenantId)
			.first();
		expect(subscription).toBeNull();

		// …and so does the feed.
		const feed = await json<{ items: unknown[] }>("/api/feed", {
			cookie,
			headers: apiHeaders(),
		});
		expect(feed.body.items).toEqual([]);
	});

	it("needs a reader", async () => {
		const response = await request("/api/feed/tenant-a", {
			method: "DELETE",
			headers: apiHeaders(),
		});

		expect(response.status).toBe(401);
	});
});
