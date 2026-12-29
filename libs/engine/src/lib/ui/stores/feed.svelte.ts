/**
 * Following feed store — what this reader's FeedDO has for them (#1548).
 *
 * Following *is* the email subscription, so this store never invents a second
 * relationship: unfollowing here also tells the subscriptions store, and the
 * visiting card's "email updates" button agrees with what the feed shows.
 */

import { api } from "#lib/utils/api.js";
import { subscriptionsStore } from "#lib/ui/stores/subscriptions.svelte.js";

/** A row as FeedDO stores it — `feed_items`, snake_case. */
interface FeedRow {
	id: string;
	tenant_id: string;
	tenant_name: string;
	tenant_subdomain: string;
	post_slug: string;
	post_title: string;
	post_excerpt: string | null;
	published_at: number;
}

/** The same row as the UI wants it. */
export interface FeedEntry {
	id: string;
	tenantId: string;
	tenantName: string;
	tenantSubdomain: string;
	postSlug: string;
	postTitle: string;
	postExcerpt: string | null;
	/** Unix seconds. */
	publishedAt: number;
	url: string;
}

function toEntry(row: FeedRow): FeedEntry {
	return {
		id: row.id,
		tenantId: row.tenant_id,
		tenantName: row.tenant_name,
		tenantSubdomain: row.tenant_subdomain,
		postSlug: row.post_slug,
		postTitle: row.post_title,
		postExcerpt: row.post_excerpt,
		publishedAt: row.published_at,
		url: `https://${row.tenant_subdomain}.grove.place/garden/${row.post_slug}`,
	};
}

let entries = $state<FeedEntry[]>([]);
let unread = $state(0);
let loading = $state(false);
let loaded = $state(false);

export const feedStore = {
	get entries() {
		return entries;
	},

	get unread() {
		return unread;
	},

	get loading() {
		return loading;
	},

	get loaded() {
		return loaded;
	},

	get hasEntries() {
		return entries.length > 0;
	},

	/** Load the first page and the unread count. Silent on failure — an empty feed. */
	async load(): Promise<void> {
		if (loading) return;
		loading = true;

		try {
			const [feed, count] = await Promise.all([
				api.get<{ items: FeedRow[] }>("/api/feed?limit=20"),
				api.get<{ unreadCount: number }>("/api/feed/unread"),
			]);
			entries = (feed?.items ?? []).map(toEntry);
			unread = count?.unreadCount ?? 0;
		} catch {
			entries = [];
			unread = 0;
		} finally {
			loaded = true;
			loading = false;
		}
	},

	/** The reader has seen the feed. Failure leaves the count alone. */
	async markRead(): Promise<void> {
		try {
			await api.post("/api/feed/mark-read", {});
			unread = 0;
		} catch {
			// A stale badge is better than an error where the reader is reading.
		}
	},

	/**
	 * Unfollow a grove: it leaves the feed *and* stops the email.
	 *
	 * One request does both on the server; this keeps the client honest by
	 * dropping the entries and telling the subscriptions store.
	 */
	async unfollow(tenantId: string): Promise<boolean> {
		try {
			await api.delete(`/api/feed/${encodeURIComponent(tenantId)}`);
			entries = entries.filter((entry) => entry.tenantId !== tenantId);
			subscriptionsStore.setSubscribed(tenantId, false);
			return true;
		} catch {
			return false;
		}
	},

	/** Forget everything, for a signed-out session or a test. */
	reset() {
		entries = [];
		unread = 0;
		loaded = false;
	},
};
