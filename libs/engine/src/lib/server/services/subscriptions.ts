/**
 * Subscriptions Service — email notification subscriptions.
 *
 * Independent from the friends system. A wanderer subscribes to a grove
 * to receive email digests when new posts are published.
 *
 * Tokens are generated for one-click, no-login unsubscribe (RFC 8058). They do
 * not expire: see `lookupUnsubscribeToken` for why.
 */

/**
 * Validate an IANA timezone string.
 * Returns the timezone if valid, null otherwise.
 */
function validateTimezone(tz: string): string | null {
	try {
		Intl.DateTimeFormat("en-US", { timeZone: tz });
		return tz;
	} catch {
		return null;
	}
}

export interface Subscription {
	id: string;
	userId: string;
	targetTenantId: string;
	email: string;
	preferredHour: number;
	timezone: string;
	createdAt: number;
}

export interface SubscriptionWithGrove extends Subscription {
	groveName: string;
	groveSubdomain: string;
}

export interface SubscriberInfo {
	subscriptionId: string;
	userId: string;
	email: string;
	preferredHour: number;
	timezone: string;
}

export interface SubscriptionTarget {
	id: string;
	name: string;
	ownerEmail: string;
}

/**
 * Resolve the grove a reader is trying to follow.
 *
 * Tenant IDs are UUIDs for groves created through onboarding but slugs for
 * older and comped groves, so a format check cannot stand in for existence —
 * ask the table. Returns null when there is no active tenant with that ID,
 * which is also what stops a subscription to a grove that does not exist.
 */
export async function getSubscriptionTarget(
	db: D1Database,
	tenantId: string,
): Promise<SubscriptionTarget | null> {
	const row = await db
		.prepare(
			`SELECT id, display_name as name, email as owner_email
			 FROM tenants
			 WHERE id = ? AND active = 1`,
		)
		.bind(tenantId)
		.first<{ id: string; name: string; owner_email: string }>();

	if (!row) return null;

	return { id: row.id, name: row.name, ownerEmail: row.owner_email };
}

export interface DigestPostInput {
	targetTenantId: string;
	slug: string;
	title: string;
	excerpt?: string | null;
	image?: string | null;
	/** Unix seconds. Defaults to now. */
	publishedAt?: number;
}

/**
 * Queue a published post for the next digest run.
 *
 * This is the only writer of `pending_notifications`. Subscriptions v1 put the
 * insert inside Meadow's FeedQueue consumer; the Great Grove Refactor deleted
 * that consumer, and nothing took over — so the digest cron has been reading a
 * table no code writes (#1857).
 *
 * `INSERT OR IGNORE` on (target_tenant_id, post_slug) makes it idempotent while a
 * post is waiting for a run. It is not a permanent "already announced" record:
 * sent rows are deleted, so a post published again weeks later would queue
 * again. Whether that is news is the caller's decision — republishing an edited
 * post is not.
 *
 * Never throws. It runs after the post is already written, and a missing email is
 * better than a failed publish.
 */
export async function queueDigestPost(db: D1Database, post: DigestPostInput): Promise<boolean> {
	try {
		// The grove's name and address are denormalised into the row so the digest
		// worker needs no join to say who the post is from.
		const tenant = await db
			.prepare(`SELECT display_name, subdomain FROM tenants WHERE id = ?`)
			.bind(post.targetTenantId)
			.first<{ display_name: string; subdomain: string }>();

		if (!tenant) return false;

		const result = await db
			.prepare(
				`INSERT OR IGNORE INTO pending_notifications
				 (id, target_tenant_id, tenant_name, tenant_subdomain, post_slug,
				  post_title, post_excerpt, post_image, published_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				crypto.randomUUID(),
				post.targetTenantId,
				tenant.display_name,
				tenant.subdomain,
				post.slug,
				post.title,
				post.excerpt || null,
				post.image || null,
				post.publishedAt ?? Math.floor(Date.now() / 1000),
			)
			.run();

		return ((result.meta as Record<string, number>)?.changes ?? 0) > 0;
	} catch (err) {
		console.error("[Subscriptions] Could not queue a pending notification:", err);
		return false;
	}
}

/**
 * Where replies to a grove's digests should go (#1865).
 *
 * One home for the key: the subscribers page writes it, the digest worker reads
 * it. A grove with nothing set sends no Reply-To, so a reader who hits reply
 * reaches Grove rather than an address the author never published.
 */
export const REPLY_TO_SETTING_KEY = "reply_to_email";

/** The author's published reply address, or null when they have not set one. */
export async function getReplyToAddress(db: D1Database, tenantId: string): Promise<string | null> {
	const row = await db
		.prepare(`SELECT setting_value FROM site_settings WHERE tenant_id = ? AND setting_key = ?`)
		.bind(tenantId, REPLY_TO_SETTING_KEY)
		.first<{ setting_value: string }>();

	const value = row?.setting_value?.trim();
	return value ? value : null;
}

/**
 * Store it, or clear it. An empty address deletes the row rather than storing
 * `""` — the difference between "no reply address" and "a broken one".
 */
export async function setReplyToAddress(
	db: D1Database,
	tenantId: string,
	email: string | null,
): Promise<void> {
	const value = email?.trim() ?? "";

	if (!value) {
		await db
			.prepare(`DELETE FROM site_settings WHERE tenant_id = ? AND setting_key = ?`)
			.bind(tenantId, REPLY_TO_SETTING_KEY)
			.run();
		return;
	}

	await db
		.prepare(
			`INSERT INTO site_settings (tenant_id, setting_key, setting_value, updated_at)
			 VALUES (?, ?, ?, unixepoch())
			 ON CONFLICT(tenant_id, setting_key)
			 DO UPDATE SET setting_value = excluded.setting_value, updated_at = unixepoch()`,
		)
		.bind(tenantId, REPLY_TO_SETTING_KEY, value)
		.run();
}

/**
 * Subscribe a user to a grove's email notifications.
 * INSERT OR IGNORE — safe to call multiple times.
 */
export async function subscribe(
	db: D1Database,
	userId: string,
	email: string,
	targetTenantId: string,
	timezone?: string,
): Promise<{ created: boolean }> {
	const id = crypto.randomUUID();
	const tz = (timezone && validateTimezone(timezone)) ?? "America/New_York";

	const result = await db
		.prepare(
			`INSERT OR IGNORE INTO subscriptions (id, user_id, target_tenant_id, email, timezone)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(id, userId, targetTenantId, email, tz)
		.run();

	return { created: ((result.meta as Record<string, number>)?.changes ?? 0) > 0 };
}

/**
 * Unsubscribe a user from a grove (authenticated).
 *
 * Takes the unsubscribe tokens with it. D1 has foreign keys off by default, so
 * `ON DELETE CASCADE` in the migration is documentation, not enforcement — a
 * token left behind is a link that still resolves to nothing but claims to be a
 * live subscription (#1861).
 */
export async function unsubscribe(
	db: D1Database,
	userId: string,
	targetTenantId: string,
): Promise<boolean> {
	await db
		.prepare(
			`DELETE FROM subscription_unsubscribe_tokens
			 WHERE subscription_id IN (
			   SELECT id FROM subscriptions WHERE user_id = ? AND target_tenant_id = ?
			 )`,
		)
		.bind(userId, targetTenantId)
		.run();

	const result = await db
		.prepare(`DELETE FROM subscriptions WHERE user_id = ? AND target_tenant_id = ?`)
		.bind(userId, targetTenantId)
		.run();

	return ((result.meta as Record<string, number>)?.changes ?? 0) > 0;
}

/**
 * Read-only lookup of an unsubscribe token.
 * Returns the grove name while the subscription is live, null otherwise.
 *
 * Tokens do not expire. They are random UUIDs sent only to the subscriber, they
 * unsubscribe that one person from that one grove, and a stale link that stops
 * working is a worse experience than a link that still works: digest after digest
 * used to carry a dead token a month after subscribing, and the page then said
 * "you're unsubscribed" while the mail kept coming (#1861).
 */
export async function lookupUnsubscribeToken(
	db: D1Database,
	token: string,
): Promise<{ groveName: string } | null> {
	const row = await db
		.prepare(
			`SELECT t.display_name as grove_name
			 FROM subscription_unsubscribe_tokens ut
			 JOIN subscriptions s ON s.id = ut.subscription_id
			 LEFT JOIN tenants t ON t.id = s.target_tenant_id
			 WHERE ut.token = ?`,
		)
		.bind(token)
		.first<{ grove_name: string }>();

	if (!row) return null;

	return { groveName: row.grove_name ?? "this grove" };
}

/**
 * Unsubscribe via a token (no login required).
 * Deletes the subscription and its tokens. Idempotent: an unknown token is a
 * request that has nothing to do, not an error.
 */
export async function unsubscribeByToken(
	db: D1Database,
	token: string,
): Promise<{ success: boolean; groveName?: string }> {
	const row = await db
		.prepare(
			`SELECT s.id, t.display_name as grove_name
			 FROM subscription_unsubscribe_tokens ut
			 JOIN subscriptions s ON s.id = ut.subscription_id
			 LEFT JOIN tenants t ON t.id = s.target_tenant_id
			 WHERE ut.token = ?`,
		)
		.bind(token)
		.first<{ id: string; grove_name: string }>();

	if (!row) return { success: false };

	await db
		.prepare(`DELETE FROM subscription_unsubscribe_tokens WHERE subscription_id = ?`)
		.bind(row.id)
		.run();
	await db.prepare(`DELETE FROM subscriptions WHERE id = ?`).bind(row.id).run();

	return { success: true, groveName: row.grove_name };
}

/**
 * Check if a user is subscribed to a grove.
 */
export async function isSubscribed(
	db: D1Database,
	userId: string,
	targetTenantId: string,
): Promise<boolean> {
	const existing = await db
		.prepare(`SELECT 1 FROM subscriptions WHERE user_id = ? AND target_tenant_id = ? LIMIT 1`)
		.bind(userId, targetTenantId)
		.first();

	return !!existing;
}

/**
 * Get all subscribers for a tenant (for sending notifications).
 */
export async function getSubscribersForTenant(
	db: D1Database,
	targetTenantId: string,
): Promise<SubscriberInfo[]> {
	const result = await db
		.prepare(
			`SELECT id, user_id, email, preferred_hour, timezone
			 FROM subscriptions
			 WHERE target_tenant_id = ?`,
		)
		.bind(targetTenantId)
		.all<{
			id: string;
			user_id: string;
			email: string;
			preferred_hour: number;
			timezone: string;
		}>();

	return (result.results ?? []).map((row) => ({
		subscriptionId: row.id,
		userId: row.user_id,
		email: row.email,
		preferredHour: row.preferred_hour,
		timezone: row.timezone,
	}));
}

/**
 * Get all subscriptions for a user (for managing preferences).
 */
export async function getUserSubscriptions(
	db: D1Database,
	userId: string,
): Promise<SubscriptionWithGrove[]> {
	const result = await db
		.prepare(
			`SELECT s.id, s.user_id, s.target_tenant_id, s.email,
			        s.preferred_hour, s.timezone, s.created_at,
			        t.display_name as grove_name, t.subdomain as grove_subdomain
			 FROM subscriptions s
			 LEFT JOIN tenants t ON t.id = s.target_tenant_id
			 WHERE s.user_id = ?
			 ORDER BY s.created_at DESC`,
		)
		.bind(userId)
		.all<{
			id: string;
			user_id: string;
			target_tenant_id: string;
			email: string;
			preferred_hour: number;
			timezone: string;
			created_at: number;
			grove_name: string;
			grove_subdomain: string;
		}>();

	return (result.results ?? []).map((row) => ({
		id: row.id,
		userId: row.user_id,
		targetTenantId: row.target_tenant_id,
		email: row.email,
		preferredHour: row.preferred_hour,
		timezone: row.timezone,
		createdAt: row.created_at,
		groveName: row.grove_name,
		groveSubdomain: row.grove_subdomain,
	}));
}

/**
 * Update subscription preferences (timezone, preferred hour).
 */
export async function updatePreferences(
	db: D1Database,
	userId: string,
	targetTenantId: string,
	prefs: { preferredHour?: number; timezone?: string },
): Promise<boolean> {
	const sets: string[] = [];
	const values: (string | number)[] = [];

	if (prefs.preferredHour !== undefined) {
		if (prefs.preferredHour < 0 || prefs.preferredHour > 23) return false;
		sets.push("preferred_hour = ?");
		values.push(prefs.preferredHour);
	}

	if (prefs.timezone !== undefined) {
		const validTz = validateTimezone(prefs.timezone);
		if (!validTz) return false;
		sets.push("timezone = ?");
		values.push(validTz);
	}

	if (sets.length === 0) return false;

	values.push(userId, targetTenantId);

	const result = await db
		.prepare(
			`UPDATE subscriptions SET ${sets.join(", ")} WHERE user_id = ? AND target_tenant_id = ?`,
		)
		.bind(...values)
		.run();

	return ((result.meta as Record<string, number>)?.changes ?? 0) > 0;
}

/**
 * Generate a one-time unsubscribe token for a subscription.
 * Reuses existing token if one already exists.
 */
export async function getOrCreateUnsubscribeToken(
	db: D1Database,
	subscriptionId: string,
): Promise<string> {
	const existing = await db
		.prepare(`SELECT token FROM subscription_unsubscribe_tokens WHERE subscription_id = ? LIMIT 1`)
		.bind(subscriptionId)
		.first<{ token: string }>();

	if (existing) return existing.token;

	const token = crypto.randomUUID();
	const id = crypto.randomUUID();

	await db
		.prepare(
			`INSERT INTO subscription_unsubscribe_tokens (id, subscription_id, token) VALUES (?, ?, ?)`,
		)
		.bind(id, subscriptionId, token)
		.run();

	return token;
}
