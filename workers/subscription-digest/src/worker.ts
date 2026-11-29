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
 * 2. For each eligible subscriber, query pending_notifications for their subscribed groves
 * 3. Group by grove, send one digest email per grove via Zephyr
 * 4. Clear a grove's posts only when every send in the run succeeded; otherwise
 *    count the failure against them and retry them on a later run (#1862)
 */

import { TZDate } from "@date-fns/tz";
import { ZephyrClient } from "@autumnsgrove/lattice/zephyr";
import { emitPulseEvent, flushPulse, initPulse } from "@autumnsgrove/lattice/pulse";
import { GROVE_EMAILS } from "@autumnsgrove/lattice/platform/config/emails";
import { getOrCreateUnsubscribeToken } from "@autumnsgrove/lattice/server/services/subscriptions";

interface Env {
	DB: D1Database;
	ZEPHYR: Fetcher;
	ZEPHYR_API_KEY: string;
	ZEPHYR_URL: string;
	UNSUBSCRIBE_BASE_URL: string;
	PULSE: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
}

interface EligibleSubscriber {
	subscription_id: string;
	user_id: string;
	email: string;
	target_tenant_id: string;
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
			`SELECT id as subscription_id, user_id, email, target_tenant_id
			 FROM subscriptions
			 WHERE ${conditions}`,
		)
		.bind(...binds)
		.all<EligibleSubscriber>();

	return result.results ?? [];
}

/**
 * Get pending notifications for a specific tenant.
 */
async function getPendingForTenant(db: D1Database, tenantId: string): Promise<PendingPost[]> {
	const result = await db
		.prepare(
			`SELECT id, tenant_name, tenant_subdomain, post_slug, post_title,
			        post_excerpt, post_image, published_at
			 FROM pending_notifications
			 WHERE target_tenant_id = ?
			 ORDER BY published_at DESC`,
		)
		.bind(tenantId)
		.all<PendingPost>();

	return result.results ?? [];
}

/**
 * How many failed runs a post survives before it stops being retried.
 *
 * Counted per run, not per subscriber. A run that could not reach everyone adds
 * one attempt to each row it failed to deliver, whoever the unreachable
 * subscriber was — so these are three failing runs, which may span different
 * subscriber hours rather than one subscriber's three windows. A grove whose
 * readers keep different hours can therefore spend the budget before the
 * subscriber who actually failed is eligible again.
 *
 * That is coarse on purpose: a per-subscriber budget needs per-subscriber
 * delivery state, which is #1893. This ceiling exists only so a permanently
 * broken send stops growing the table and says so in the summary, instead of
 * retrying silently forever.
 */
const MAX_ATTEMPTS = 3;

/** D1 caps a statement at 100 bound parameters. */
function chunk<T>(items: T[], size = 100): T[][] {
	const batches: T[][] = [];
	for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
	return batches;
}

/**
 * A key identifying this exact batch of posts.
 *
 * The key used to be the date, so two posts published the same day produced the
 * same key and Zephyr — Resend underneath — silently dropped the second one
 * (#1862). Hashing the post IDs keeps the key short, different for a different
 * batch, and identical when the same batch is retried.
 *
 * Because the hash covers the whole batch, a post that arrives between a partial
 * failure and its retry changes the key, and subscribers already reached get a
 * second digest. Rare — it needs a failure and a publish in the same window — and
 * the alternative is a per-post key, which belongs with #1893's per-subscriber
 * delivery model rather than here.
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

/** Remove rows that were delivered to everyone this run. */
async function clearPending(db: D1Database, ids: string[]): Promise<void> {
	for (const batch of chunk(ids)) {
		const placeholders = batch.map(() => "?").join(",");
		await db
			.prepare(`DELETE FROM pending_notifications WHERE id IN (${placeholders})`)
			.bind(...batch)
			.run();
	}
}

/**
 * Count a failed run against the posts it could not deliver, and drop the ones
 * that have run out of retries.
 *
 * Returns how many gave up.
 */
async function recordFailure(db: D1Database, ids: string[]): Promise<number> {
	for (const batch of chunk(ids)) {
		const placeholders = batch.map(() => "?").join(",");
		await db
			.prepare(
				`UPDATE pending_notifications SET attempts = attempts + 1 WHERE id IN (${placeholders})`,
			)
			.bind(...batch)
			.run();
	}

	let gaveUp = 0;
	for (const batch of chunk(ids)) {
		const placeholders = batch.map(() => "?").join(",");
		const result = await db
			.prepare(`DELETE FROM pending_notifications WHERE attempts >= ? AND id IN (${placeholders})`)
			.bind(MAX_ATTEMPTS, ...batch)
			.run();
		gaveUp += (result.meta as Record<string, number>)?.changes ?? 0;
	}

	return gaveUp;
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

export default {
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

		// 3. For each tenant, get pending posts and send digests
		let sent = 0;
		let failed = 0;
		let cleared = 0;
		const undeliveredPostIds: string[] = [];

		for (const [tenantId, subscribers] of byTenant) {
			const posts = await getPendingForTenant(env.DB, tenantId);
			if (!posts.length) continue;

			const batchId = await batchKey(posts);
			let undelivered = 0;

			// Send to each subscriber for this tenant
			for (const subscriber of subscribers) {
				const token = await getOrCreateUnsubscribeToken(env.DB, subscriber.subscription_id);
				const unsubscribeUrl = `${env.UNSUBSCRIBE_BASE_URL}?token=${token}`;

				const success = await sendDigestEmail(zephyr, subscriber, posts, unsubscribeUrl, batchId);
				if (success) {
					sent++;
				} else {
					failed++;
					undelivered++;
				}
			}

			// Only a run in which every send succeeded may clear these posts. One
			// unreachable mailbox used to delete the row and lose the post for
			// everyone (#1862).
			const postIds = posts.map((post) => post.id);
			if (undelivered === 0) {
				await clearPending(env.DB, postIds);
				cleared += postIds.length;
			} else {
				undeliveredPostIds.push(...postIds);
			}
		}

		// 4. Rows nobody could be reached for are retried on a later run, until
		// they run out of attempts and are dropped on purpose.
		let gaveUp = 0;
		if (undeliveredPostIds.length) {
			gaveUp = await recordFailure(env.DB, undeliveredPostIds);
		}
		const retrying = undeliveredPostIds.length - gaveUp;

		console.log(
			`[Digest] Complete: ${sent} sent, ${failed} failed, ${cleared} notifications cleared, ` +
				`${retrying} retrying, ${gaveUp} gave up`,
		);
	},
};
