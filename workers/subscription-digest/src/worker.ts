/**
 * Subscription Digest Worker
 *
 * Hourly cron that sends timezone-aware email digests to subscribers.
 * Each hour, it identifies subscribers whose local time matches their
 * preferred notification hour, then sends a batched digest of new posts
 * from the groves they follow.
 *
 * Flow:
 * 1. Query subscriptions where current UTC hour = preferred_hour in their timezone
 * 2. For each eligible subscriber, take the posts published since their own mark
 * 3. Send one digest email per subscriber and grove via Zephyr
 * 4. Move that subscription's mark only if the send worked, then age out old posts
 *
 * Delivery is per subscription, not per run: a post stays queued until every
 * reader has had their hour, so one timezone cannot consume another's copy (#1893).
 */

import { TZDate } from "@date-fns/tz";
import { ZephyrClient } from "@autumnsgrove/lattice/zephyr";
import { emitPulseEvent, flushPulse, initPulse } from "@autumnsgrove/lattice/pulse";
import { GROVE_EMAILS } from "@autumnsgrove/lattice/platform/config/emails";
import {
	getOrCreateUnsubscribeToken,
	getReplyToAddress,
	unsubscribeByToken,
} from "@autumnsgrove/lattice/server/services/subscriptions";

interface Env {
	DB: D1Database;
	ZEPHYR: Fetcher;
	ZEPHYR_API_KEY: string;
	ZEPHYR_URL: string;
	UNSUBSCRIBE_PAGE_URL: string;
	UNSUBSCRIBE_ONE_CLICK_URL: string;
	PULSE: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
}

interface EligibleSubscriber {
	subscription_id: string;
	user_id: string;
	email: string;
	target_tenant_id: string;
	/** Newest post this subscription has been sent. Null before migration 132. */
	last_digest_at: number | null;
	created_at: number;
}

interface PendingPost {
	id: string;
	tenant_name: string;
	tenant_subdomain: string;
	post_slug: string;
	post_title: string;
	post_excerpt: string | null;
	post_image: string | null;
	published_at: number;
}

/**
 * Get all distinct timezones that have subscribers, then check which ones
 * have their current local hour matching any subscriber's preferred_hour.
 *
 * Returns subscription IDs of eligible subscribers.
 */
async function getEligibleSubscribers(db: D1Database): Promise<EligibleSubscriber[]> {
	// Get distinct timezone + preferred_hour combos
	const combos = await db
		.prepare(`SELECT DISTINCT timezone, preferred_hour FROM subscriptions`)
		.all<{ timezone: string; preferred_hour: number }>();

	if (!combos.results?.length) return [];

	// Check which combos match the current hour
	const matchingTimezones: { tz: string; hour: number }[] = [];
	for (const combo of combos.results) {
		try {
			const now = new TZDate(new Date(), combo.timezone);
			const currentHour = now.getHours();
			if (currentHour === combo.preferred_hour) {
				matchingTimezones.push({ tz: combo.timezone, hour: combo.preferred_hour });
			}
		} catch {
			// Invalid timezone — skip
			console.warn(`[Digest] Invalid timezone: ${combo.timezone}`);
		}
	}

	if (!matchingTimezones.length) return [];

	// Query all eligible subscribers
	const conditions = matchingTimezones
		.map(() => "(timezone = ? AND preferred_hour = ?)")
		.join(" OR ");
	const binds = matchingTimezones.flatMap((m) => [m.tz, m.hour]);

	const result = await db
		.prepare(
			`SELECT id as subscription_id, user_id, email, target_tenant_id,
			        last_digest_at, created_at
			 FROM subscriptions
			 WHERE ${conditions}`,
		)
		.bind(...binds)
		.all<EligibleSubscriber>();

	return result.results ?? [];
}

/**
 * Posts this subscription has not been sent yet.
 *
 * Ascending, because the run needs the newest one to move the mark to. A null
 * mark — a row written before migration 132 — falls back to `created_at`, the
 * moment the reader subscribed, so nobody is handed a backlog.
 */
async function getPendingForTenant(
	db: D1Database,
	tenantId: string,
	since: number,
): Promise<PendingPost[]> {
	const result = await db
		.prepare(
			`SELECT id, tenant_name, tenant_subdomain, post_slug, post_title,
			        post_excerpt, post_image, published_at
			 FROM pending_notifications
			 WHERE target_tenant_id = ? AND published_at > ?
			 ORDER BY published_at ASC`,
		)
		.bind(tenantId, since)
		.all<PendingPost>();

	return result.results ?? [];
}

/**
 * How long a published post stays available to send.
 *
 * A subscriber is eligible at one hour a day, and a weekly cadence (#1895) needs a
 * week of posts waiting for it, so the queue has to outlive a single run. Thirty
 * days is the ceiling; nothing here depends on it beyond keeping the table bounded.
 */
const PENDING_RETENTION_DAYS = 30;

/**
 * A key identifying this exact batch of posts.
 *
 * The key used to be the date, so two posts published the same day produced the
 * same key and Zephyr — Resend underneath — silently dropped the second one
 * (#1862). Hashing the post IDs keeps the key short, different for a different
 * batch, and identical when the same batch is retried.
 */
async function batchKey(posts: PendingPost[]): Promise<string> {
	const ids = posts
		.map((post) => post.id)
		.sort()
		.join(",");
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ids));
	return [...new Uint8Array(digest)]
		.slice(0, 8)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/**
 * Move a subscription's mark to the newest post it has been sent.
 *
 * Only called after a send succeeded: a failure must leave the mark where it was,
 * so the same posts come back at the next run. This is what keeps one unreachable
 * mailbox from costing every other subscriber their copy (#1893).
 */
async function advanceMark(
	db: D1Database,
	subscriptionId: string,
	deliveredThrough: number,
): Promise<void> {
	await db
		.prepare(`UPDATE subscriptions SET last_digest_at = ? WHERE id = ?`)
		.bind(deliveredThrough, subscriptionId)
		.run();
}

/**
 * Drop posts nothing can still need.
 *
 * The queue is no longer cleared by a successful send — a post has to stay while
 * other subscribers' hours come round — so it is bounded by age instead.
 */
async function pruneOldPosts(db: D1Database, nowSeconds: number): Promise<number> {
	const cutoff = nowSeconds - PENDING_RETENTION_DAYS * 24 * 60 * 60;
	const result = await db
		.prepare(`DELETE FROM pending_notifications WHERE published_at < ?`)
		.bind(cutoff)
		.run();

	return (result.meta as Record<string, number>)?.changes ?? 0;
}

/**
 * Send a digest email for one subscriber + one grove's pending posts.
 */
async function sendDigestEmail(
	zephyr: ZephyrClient,
	subscriber: EligibleSubscriber,
	posts: PendingPost[],
	unsubscribeUrl: string,
	batchId: string,
	replyTo: string | null,
): Promise<boolean> {
	const groveName = posts[0].tenant_name;
	const groveSubdomain = posts[0].tenant_subdomain;

	try {
		const result = await zephyr.send({
			type: "notification",
			template: "SubscriptionDigestEmail",
			to: subscriber.email,
			// The digest is about someone else's work, so it says so and comes
			// from Grove rather than from a person. Per-grove identity and
			// reply-to are #1865.
			from: GROVE_EMAILS.notifications.address,
			fromName: `${groveName} (via Grove)`,
			// Only when the author published one (#1865). Otherwise a reader who
			// hits reply reaches Grove, which is honest, rather than an address
			// nobody chose to share.
			...(replyTo ? { replyTo } : {}),
			subject:
				posts.length === 1
					? `New from ${groveName}: ${posts[0].post_title}`
					: `${posts.length} new posts from ${groveName}`,
			data: {
				groveName,
				groveSubdomain,
				posts: posts.map((p) => ({
					title: p.post_title,
					excerpt: p.post_excerpt,
					slug: p.post_slug,
					image: p.post_image,
					url: `https://${groveSubdomain}.grove.place/garden/${p.post_slug}`,
				})),
				unsubscribeUrl,
			},
			source: "subscription-digest",
			idempotencyKey: `sub-digest:${subscriber.user_id}:${subscriber.target_tenant_id}:${batchId}`,
			headers: {
				"List-Unsubscribe": `<${unsubscribeUrl}>`,
				"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
			},
		});

		return result.success;
	} catch (err) {
		console.error(
			`[Digest] Failed to send digest for user ${subscriber.user_id} / ${groveSubdomain}:`,
			err,
		);
		return false;
	}
}

/**
 * Refuse to start a run that cannot send.
 *
 * An unset key hashes the empty string, so every send came back 401 — and the
 * worker caught it, logged it under `failed`, and reported a finished run. That
 * is why this never showed up anywhere (#1858). Throwing fails the cron invocation
 * itself, and the Pulse event is the copy that outlives `wrangler tail`.
 */
async function requireZephyrKey(env: Env): Promise<void> {
	if (env.ZEPHYR_API_KEY) return;

	const detail =
		"ZEPHYR_API_KEY is not set, so no digest can be sent. Set it with " +
		"`gw secret apply ZEPHYR_API_KEY --worker grove-subscription-digest`.";

	// A run summary that counts the failure, because the run never gets to the end.
	console.error(`[Digest] Aborted: 0 sent, 0 failed, 0 notifications cleared. ${detail}`);

	try {
		initPulse(env.PULSE);
		emitPulseEvent("error.server", {
			app: "subscription-digest",
			metadata: { message: detail, reason: "missing_zephyr_api_key" },
		});
		await flushPulse();
	} catch {
		// Observability must never break the product it observes.
	}

	throw new Error(detail);
}

/** The one path this worker answers over HTTP. */
const UNSUBSCRIBE_PATH = "/unsubscribe";

/**
 * One-click unsubscribe, as the mail headers advertise it (#1861).
 *
 * RFC 8058 says a client POSTs `List-Unsubscribe=One-Click` to the URL in
 * `List-Unsubscribe` and that is the whole interaction: no form field, no cookie,
 * no confirmation page. That POST arrives as a form content type with no Origin
 * header — exactly what SvelteKit refuses before any application code runs — so
 * the endpoint lives on the worker that sends the mail rather than on grove.place.
 *
 * The other half of the RFC is a person clicking the link, which is a GET. That
 * one redirects to the page, where they can read who is emailing them before
 * anything happens.
 */
async function handleUnsubscribe(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	if (url.pathname !== UNSUBSCRIBE_PATH) {
		return new Response("Not found", { status: 404 });
	}

	const token = url.searchParams.get("token");
	if (!token) {
		return new Response("Missing token", { status: 400 });
	}

	if (request.method === "GET") {
		return Response.redirect(`${env.UNSUBSCRIBE_PAGE_URL}?token=${encodeURIComponent(token)}`, 302);
	}

	if (request.method !== "POST") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "GET, POST" },
		});
	}

	// The body is `List-Unsubscribe=One-Click`; the token is the whole credential,
	// so the body only has to be ignored safely.
	await unsubscribeByToken(env.DB, token);

	// 200 even when nothing matched. The request has been honoured and there is
	// nothing left to do; a 4xx would only make the client try again, and a token
	// that never matched cannot mean "still subscribed".
	return new Response("Unsubscribed", {
		status: 200,
		headers: { "Cache-Control": "no-store" },
	});
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		return handleUnsubscribe(request, env);
	},
	async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
		console.log("[Digest] Starting subscription digest run");

		await requireZephyrKey(env);

		const zephyr = new ZephyrClient({
			baseUrl: env.ZEPHYR_URL,
			apiKey: env.ZEPHYR_API_KEY,
			fetcher: env.ZEPHYR,
		});

		// 1. Find eligible subscribers (whose local time matches their preferred hour)
		const eligible = await getEligibleSubscribers(env.DB);
		if (!eligible.length) {
			console.log("[Digest] No eligible subscribers this hour");
			return;
		}
		console.log(`[Digest] Found ${eligible.length} eligible subscribers`);

		// 2. Group subscribers by target tenant
		const byTenant = new Map<string, EligibleSubscriber[]>();
		for (const sub of eligible) {
			const group = byTenant.get(sub.target_tenant_id) ?? [];
			group.push(sub);
			byTenant.set(sub.target_tenant_id, group);
		}

		// 3. For each tenant, send each eligible subscriber only what they have not
		// had yet. Posts stay in the queue for other hours' subscribers.
		let sent = 0;
		let failed = 0;
		let advanced = 0;

		for (const [tenantId, subscribers] of byTenant) {
			// One lookup per grove per run, not per subscriber.
			const replyTo = await getReplyToAddress(env.DB, tenantId);

			for (const subscriber of subscribers) {
				// A null mark predates migration 132; the subscription's own creation is
				// the honest floor, so a reader is never handed a backlog.
				const since = subscriber.last_digest_at ?? subscriber.created_at;
				const posts = await getPendingForTenant(env.DB, tenantId, since);
				if (!posts.length) continue;

				const batchId = await batchKey(posts);
				const token = await getOrCreateUnsubscribeToken(env.DB, subscriber.subscription_id);
				const unsubscribeUrl = `${env.UNSUBSCRIBE_ONE_CLICK_URL}?token=${token}`;

				const success = await sendDigestEmail(
					zephyr,
					subscriber,
					posts,
					unsubscribeUrl,
					batchId,
					replyTo,
				);

				if (!success) {
					// The mark stays put, so these posts come back at this subscriber's
					// next hour instead of being lost (#1862, #1893).
					failed++;
					continue;
				}

				sent++;
				await advanceMark(env.DB, subscriber.subscription_id, posts[posts.length - 1].published_at);
				advanced++;
			}
		}

		// 4. Age out what nothing can need any more. The queue is not cleared by a
		// successful send: a post has to outlive the other subscribers' hours.
		const pruned = await pruneOldPosts(env.DB, Math.floor(Date.now() / 1000));

		console.log(
			`[Digest] Complete: ${sent} sent, ${failed} failed, ${advanced} subscribers advanced, ` +
				`${pruned} old notifications pruned`,
		);
	},
};
