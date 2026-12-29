/**
 * Subscriptions store — client-side state for email notification subscriptions.
 *
 * Independent of the friends store. Tracks which groves the current user
 * has subscribed to for email notifications.
 *
 * Follows the friends.svelte.ts pattern: module-level $state variables,
 * exported as a plain object with getters and methods.
 */

import { api } from "#lib/utils/api.js";

/** One grove this reader subscribes to, as the People column needs it. */
export interface SubscribedGrove {
	tenantId: string;
	name: string;
	subdomain: string;
	/** Unix seconds. */
	subscribedAt: number;
}

let subscribed = $state<Set<string>>(new Set());
let loading = $state<Set<string>>(new Set());
let groves = $state<SubscribedGrove[]>([]);
let grovesLoaded = $state(false);

export const subscriptionsStore = {
	/** The whole list, for the People column. Empty until `loadGroves()` runs. */
	get groves() {
		return groves;
	},

	get grovesLoaded() {
		return grovesLoaded;
	},

	/**
	 * Load every subscription this reader has.
	 *
	 * The feed could answer "does this grove post?", but not "who do I subscribe
	 * to?" — a grove with no new posts still belongs in People, and it is the one
	 * a reader is most likely to have forgotten.
	 */
	async loadGroves(): Promise<void> {
		try {
			const result = await api.get<{ items: SubscribedGrove[] }>("/api/subscriptions");
			// A row without a tenant and a name cannot be drawn, and a sort on a
			// missing name throws — so shape is checked here rather than trusted to
			// whatever the endpoint returned this release.
			groves = (result?.items ?? []).filter(
				(item): item is SubscribedGrove =>
					typeof item?.tenantId === "string" && typeof item?.name === "string",
			);
			// The same list decides `isSubscribed`, so a component that never asked
			// per grove still gets the right answer.
			subscribed = new Set(groves.map((grove) => grove.tenantId));
		} catch {
			groves = [];
		} finally {
			grovesLoaded = true;
		}
	},

	/** Back to an empty store. Tests and sign-out both need it. */
	reset() {
		subscribed = new Set();
		loading = new Set();
		groves = [];
		grovesLoaded = false;
	},

	/**
	 * Keep the list and the set agreeing.
	 *
	 * `subscribe`/`unsubscribe` are the only writers, and both already know the
	 * tenant; a grove leaving the list is the one thing they cannot do alone
	 * because they were never told its name.
	 */
	syncGrove(grove: SubscribedGrove, value: boolean) {
		if (value) {
			if (!groves.some((entry) => entry.tenantId === grove.tenantId)) {
				groves = [grove, ...groves];
			}
			return;
		}
		groves = groves.filter((entry) => entry.tenantId !== grove.tenantId);
	},

	isSubscribed(tenantId: string): boolean {
		return subscribed.has(tenantId);
	},

	isLoading(tenantId: string): boolean {
		return loading.has(tenantId);
	},

	/** Mark a tenant as subscribed (from server-side load). */
	setSubscribed(tenantId: string, value: boolean) {
		if (value) {
			subscribed = new Set([...subscribed, tenantId]);
		} else {
			subscribed = new Set([...subscribed].filter((id) => id !== tenantId));
		}
	},

	async subscribe(tenantId: string): Promise<boolean> {
		if (loading.has(tenantId)) return false;
		loading = new Set([...loading, tenantId]);

		try {
			const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
			await api.post(`/api/subscriptions/${tenantId}`, { timezone: tz });
			subscribed = new Set([...subscribed, tenantId]);
			return true;
		} catch {
			return false;
		} finally {
			loading = new Set([...loading].filter((id) => id !== tenantId));
		}
	},

	async unsubscribe(tenantId: string): Promise<boolean> {
		if (loading.has(tenantId)) return false;
		loading = new Set([...loading, tenantId]);

		try {
			await api.delete(`/api/subscriptions/${tenantId}`);
			subscribed = new Set([...subscribed].filter((id) => id !== tenantId));
			return true;
		} catch {
			return false;
		} finally {
			loading = new Set([...loading].filter((id) => id !== tenantId));
		}
	},

	async checkAndCache(tenantId: string): Promise<boolean> {
		try {
			const result = await api.get<{ subscribed: boolean }>(`/api/subscriptions/${tenantId}`);
			if (result) {
				this.setSubscribed(tenantId, result.subscribed);
				return result.subscribed;
			}
			return false;
		} catch {
			return false;
		}
	},
};
