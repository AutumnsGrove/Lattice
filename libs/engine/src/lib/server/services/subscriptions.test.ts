/**
 * Subscriptions Service Tests
 *
 * Tests subscribe/unsubscribe, token lifecycle (creation, lookup, TTL),
 * timezone validation, and preference updates.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	getReplyToAddress,
	getSubscriptionTarget,
	queueDigestPost,
	REPLY_TO_SETTING_KEY,
	setReplyToAddress,
	subscribe,
	unsubscribe,
	unsubscribeByToken,
	lookupUnsubscribeToken,
	isSubscribed,
	getSubscribersForTenant,
	getUserSubscriptions,
	updatePreferences,
	getOrCreateUnsubscribeToken,
} from "./subscriptions";

// ── Mock D1 ────────────────────────────────────────────────────────────────

function createMockDB(overrides?: {
	firstResult?: unknown;
	allResults?: unknown[];
	runChanges?: number;
}) {
	const runResult = {
		success: true,
		meta: { changes: overrides?.runChanges ?? 1 },
	};

	return {
		prepare: vi.fn(() => ({
			bind: vi.fn().mockReturnThis(),
			first: vi.fn().mockResolvedValue(overrides?.firstResult ?? null),
			all: vi.fn().mockResolvedValue({ results: overrides?.allResults ?? [] }),
			run: vi.fn().mockResolvedValue(runResult),
		})),
	} as unknown as D1Database;
}

// ── getSubscriptionTarget ─────────────────────────────────────────────────

describe("getSubscriptionTarget", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns the grove name and owner email", async () => {
		const db = createMockDB({
			firstResult: {
				id: "0b0d6d0e-0000-4000-8000-000000000001",
				name: "Dante",
				owner_email: "dante@example.com",
			},
		});

		const target = await getSubscriptionTarget(db, "0b0d6d0e-0000-4000-8000-000000000001");

		expect(target).toEqual({
			id: "0b0d6d0e-0000-4000-8000-000000000001",
			name: "Dante",
			ownerEmail: "dante@example.com",
		});
	});

	it("returns null when no active tenant has that id", async () => {
		const db = createMockDB({ firstResult: null });

		expect(await getSubscriptionTarget(db, "no-such-grove")).toBeNull();
	});
});

// ── queueDigestPost ───────────────────────────────────────────────────────

describe("queueDigestPost", () => {
	beforeEach(() => vi.clearAllMocks());

	it("writes the grove's name and address onto the row", async () => {
		const db = createMockDB({
			firstResult: { display_name: "Dante's Grove", subdomain: "dantedino" },
			runChanges: 1,
		});

		const queued = await queueDigestPost(db, {
			targetTenantId: "tenant-1",
			slug: "a-new-post",
			title: "A New Post",
			excerpt: "An excerpt",
			image: "https://cdn.example/image.jpg",
			publishedAt: 1_700_000_000,
		});

		expect(queued).toBe(true);
		const insert = vi.mocked(db.prepare).mock.calls.at(-1)?.[0] as string;
		expect(insert).toContain("INSERT OR IGNORE INTO pending_notifications");
	});

	it("is idempotent — a row already waiting counts as not queued", async () => {
		// `INSERT OR IGNORE` reports zero changes when (tenant, slug) is already there.
		const db = createMockDB({
			firstResult: { display_name: "Dante's Grove", subdomain: "dantedino" },
			runChanges: 0,
		});

		const queued = await queueDigestPost(db, {
			targetTenantId: "tenant-1",
			slug: "a-new-post",
			title: "A New Post",
		});

		expect(queued).toBe(false);
	});

	it("queues nothing when the grove is gone", async () => {
		const db = createMockDB({ firstResult: null });

		expect(await queueDigestPost(db, { targetTenantId: "gone", slug: "post", title: "Post" })).toBe(
			false,
		);
	});

	it("never throws — a broken insert cannot fail the publish", async () => {
		const db = {
			prepare: vi.fn(() => {
				throw new Error("D1 unavailable");
			}),
		} as unknown as D1Database;

		await expect(
			queueDigestPost(db, { targetTenantId: "tenant-1", slug: "post", title: "Post" }),
		).resolves.toBe(false);
	});
});

// ── subscribe ──────────────────────────────────────────────────────────────

describe("subscribe", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should insert a subscription and return created=true", async () => {
		const db = createMockDB({ runChanges: 1 });

		const result = await subscribe(db, "user-1", "test@example.com", "tenant-1");

		expect(result.created).toBe(true);
		expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("INSERT OR IGNORE"));
	});

	it("should return created=false for duplicate subscription (INSERT OR IGNORE)", async () => {
		const db = createMockDB({ runChanges: 0 });

		const result = await subscribe(db, "user-1", "test@example.com", "tenant-1");

		expect(result.created).toBe(false);
	});

	it("should use provided timezone when valid", async () => {
		const db = createMockDB();

		await subscribe(db, "user-1", "test@example.com", "tenant-1", "Europe/London");

		const prepareCall = vi.mocked(db.prepare).mock.results[0].value;
		const bindCall = prepareCall.bind.mock.calls[0];
		expect(bindCall[4]).toBe("Europe/London");
	});

	it("should fall back to America/New_York for invalid timezone", async () => {
		const db = createMockDB();

		await subscribe(db, "user-1", "test@example.com", "tenant-1", "Invalid/Timezone");

		const prepareCall = vi.mocked(db.prepare).mock.results[0].value;
		const bindCall = prepareCall.bind.mock.calls[0];
		expect(bindCall[4]).toBe("America/New_York");
	});

	it("should fall back to America/New_York when no timezone provided", async () => {
		const db = createMockDB();

		await subscribe(db, "user-1", "test@example.com", "tenant-1");

		const prepareCall = vi.mocked(db.prepare).mock.results[0].value;
		const bindCall = prepareCall.bind.mock.calls[0];
		expect(bindCall[4]).toBe("America/New_York");
	});
});

// ── unsubscribe ────────────────────────────────────────────────────────────

describe("unsubscribe", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should delete tokens before the subscription", async () => {
		const db = createMockDB({ runChanges: 1 });

		const result = await unsubscribe(db, "user-1", "tenant-1");

		expect(result).toBe(true);
		// D1 has foreign keys off by default, so the cascade in the migration does
		// not run: the tokens have to go explicitly (#1861).
		const statements = vi.mocked(db.prepare).mock.calls.map((call) => call[0] as string);
		expect(statements[0]).toContain("DELETE FROM subscription_unsubscribe_tokens");
		expect(statements[1]).toContain("DELETE FROM subscriptions");
	});

	it("should return false when subscription doesn't exist", async () => {
		const db = createMockDB({ runChanges: 0 });

		const result = await unsubscribe(db, "user-1", "tenant-nonexistent");

		expect(result).toBe(false);
	});
});

// ── isSubscribed ───────────────────────────────────────────────────────────

describe("isSubscribed", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should return true when subscription exists", async () => {
		const db = createMockDB({ firstResult: { "1": 1 } });

		const result = await isSubscribed(db, "user-1", "tenant-1");

		expect(result).toBe(true);
	});

	it("should return false when subscription doesn't exist", async () => {
		const db = createMockDB({ firstResult: null });

		const result = await isSubscribed(db, "user-1", "tenant-1");

		expect(result).toBe(false);
	});
});

// ── lookupUnsubscribeToken ─────────────────────────────────────────────────

describe("lookupUnsubscribeToken", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should return grove name for valid token", async () => {
		const db = createMockDB({ firstResult: { grove_name: "Autumn's Grove" } });

		const result = await lookupUnsubscribeToken(db, "valid-token");

		expect(result).toEqual({ groveName: "Autumn's Grove" });
	});

	it("should return null for nonexistent token", async () => {
		const db = createMockDB({ firstResult: null });

		const result = await lookupUnsubscribeToken(db, "bad-token");

		expect(result).toBeNull();
	});

	it("should still resolve a token issued months ago", async () => {
		// Tokens do not expire (#1861): a dead link that claims success while the
		// digest keeps arriving is worse than a link that keeps working.
		const db = createMockDB({
			firstResult: { grove_name: "Old Grove" },
		});

		const result = await lookupUnsubscribeToken(db, "old-token");

		expect(result).toEqual({ groveName: "Old Grove" });
		const sql = vi.mocked(db.prepare).mock.calls[0]?.[0] as string;
		expect(sql).not.toContain("created_at");
	});

	it("should fall back to 'this grove' when display_name is null", async () => {
		const db = createMockDB({ firstResult: { grove_name: null } });

		const result = await lookupUnsubscribeToken(db, "valid-token");

		expect(result).toEqual({ groveName: "this grove" });
	});
});

// ── unsubscribeByToken ─────────────────────────────────────────────────────

describe("unsubscribeByToken", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should delete the subscription and its tokens for a valid token", async () => {
		const db = createMockDB({
			firstResult: { id: "sub-1", grove_name: "Test Grove" },
		});

		const result = await unsubscribeByToken(db, "valid-token");

		expect(result.success).toBe(true);
		expect(result.groveName).toBe("Test Grove");
		const statements = vi.mocked(db.prepare).mock.calls.map((call) => call[0] as string);
		expect(statements).toHaveLength(3);
		expect(statements[1]).toContain("DELETE FROM subscription_unsubscribe_tokens");
		expect(statements[2]).toContain("DELETE FROM subscriptions");
	});

	it("should return success=false for nonexistent token", async () => {
		const db = createMockDB({ firstResult: null });

		const result = await unsubscribeByToken(db, "bad-token");

		expect(result.success).toBe(false);
	});

	it("should be idempotent — a second call finds nothing and still reports no error", async () => {
		const db = createMockDB({ firstResult: null });

		const result = await unsubscribeByToken(db, "already-used-token");

		expect(result).toEqual({ success: false });
		expect(db.prepare).toHaveBeenCalledTimes(1);
	});
});

// ── getSubscribersForTenant ────────────────────────────────────────────────

describe("getSubscribersForTenant", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should return mapped subscriber list", async () => {
		const db = createMockDB({
			allResults: [
				{
					id: "sub-1",
					user_id: "user-1",
					email: "test@example.com",
					preferred_hour: 9,
					timezone: "America/New_York",
				},
			],
		});

		const result = await getSubscribersForTenant(db, "tenant-1");

		expect(result).toEqual([
			{
				subscriptionId: "sub-1",
				userId: "user-1",
				email: "test@example.com",
				preferredHour: 9,
				timezone: "America/New_York",
			},
		]);
	});

	it("should return empty array when no subscribers", async () => {
		const db = createMockDB({ allResults: [] });

		const result = await getSubscribersForTenant(db, "tenant-empty");

		expect(result).toEqual([]);
	});
});

// ── getUserSubscriptions ───────────────────────────────────────────────────

describe("getUserSubscriptions", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should return subscriptions with grove info", async () => {
		const db = createMockDB({
			allResults: [
				{
					id: "sub-1",
					user_id: "user-1",
					target_tenant_id: "tenant-1",
					email: "test@example.com",
					preferred_hour: 9,
					timezone: "America/New_York",
					created_at: 1700000000,
					grove_name: "Autumn's Grove",
					grove_subdomain: "autumn",
				},
			],
		});

		const result = await getUserSubscriptions(db, "user-1");

		expect(result).toHaveLength(1);
		expect(result[0].groveName).toBe("Autumn's Grove");
		expect(result[0].groveSubdomain).toBe("autumn");
		expect(result[0].preferredHour).toBe(9);
	});
});

// ── updatePreferences ──────────────────────────────────────────────────────

describe("updatePreferences", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should update preferred hour", async () => {
		const db = createMockDB({ runChanges: 1 });

		const result = await updatePreferences(db, "user-1", "tenant-1", { preferredHour: 14 });

		expect(result).toBe(true);
	});

	it("should reject hour < 0", async () => {
		const db = createMockDB();

		const result = await updatePreferences(db, "user-1", "tenant-1", { preferredHour: -1 });

		expect(result).toBe(false);
	});

	it("should reject hour > 23", async () => {
		const db = createMockDB();

		const result = await updatePreferences(db, "user-1", "tenant-1", { preferredHour: 24 });

		expect(result).toBe(false);
	});

	it("should reject invalid timezone", async () => {
		const db = createMockDB();

		const result = await updatePreferences(db, "user-1", "tenant-1", {
			timezone: "Not/A/Timezone",
		});

		expect(result).toBe(false);
	});

	it("should accept valid timezone", async () => {
		const db = createMockDB({ runChanges: 1 });

		const result = await updatePreferences(db, "user-1", "tenant-1", {
			timezone: "Asia/Tokyo",
		});

		expect(result).toBe(true);
	});

	it("should return false when no preferences provided", async () => {
		const db = createMockDB();

		const result = await updatePreferences(db, "user-1", "tenant-1", {});

		expect(result).toBe(false);
	});

	it("should update both hour and timezone together", async () => {
		const db = createMockDB({ runChanges: 1 });

		const result = await updatePreferences(db, "user-1", "tenant-1", {
			preferredHour: 8,
			timezone: "Europe/Berlin",
		});

		expect(result).toBe(true);
	});
});

// ── getOrCreateUnsubscribeToken ────────────────────────────────────────────

describe("getOrCreateUnsubscribeToken", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should return existing token when one exists", async () => {
		const db = createMockDB({ firstResult: { token: "existing-token-uuid" } });

		const token = await getOrCreateUnsubscribeToken(db, "sub-1");

		expect(token).toBe("existing-token-uuid");
		// Should only prepare once (the SELECT), not the INSERT
		expect(db.prepare).toHaveBeenCalledTimes(1);
	});

	it("should create new token when none exists", async () => {
		const db = createMockDB({ firstResult: null });

		const token = await getOrCreateUnsubscribeToken(db, "sub-1");

		expect(token).toBeTruthy();
		expect(typeof token).toBe("string");
		// Should prepare twice: SELECT then INSERT
		expect(db.prepare).toHaveBeenCalledTimes(2);
	});
});

// ── reply-to address (#1865) ───────────────────────────────────────────────

describe("getReplyToAddress", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns the address the author published", async () => {
		const db = createMockDB({ firstResult: { setting_value: "dante@example.com" } });

		expect(await getReplyToAddress(db, "tenant-1")).toBe("dante@example.com");
	});

	it("returns null when nothing is set, so no Reply-To is sent", async () => {
		// The owner's account address is their login identity; it is never used here.
		const db = createMockDB({ firstResult: null });

		expect(await getReplyToAddress(db, "tenant-1")).toBeNull();
	});

	it("treats a blank value as unset", async () => {
		const db = createMockDB({ firstResult: { setting_value: "   " } });

		expect(await getReplyToAddress(db, "tenant-1")).toBeNull();
	});
});

describe("setReplyToAddress", () => {
	beforeEach(() => vi.clearAllMocks());

	it("upserts the setting", async () => {
		const db = createMockDB({ runChanges: 1 });

		await setReplyToAddress(db, "tenant-1", " dante@example.com ");

		const sql = vi.mocked(db.prepare).mock.calls[0]?.[0] as string;
		expect(sql).toContain("INSERT INTO site_settings");
		expect(sql).toContain("ON CONFLICT");
		const statement = vi.mocked(db.prepare).mock.results[0].value;
		expect(statement.bind.mock.calls[0]).toEqual([
			"tenant-1",
			REPLY_TO_SETTING_KEY,
			"dante@example.com",
		]);
	});

	it("clears the row rather than storing an empty string", async () => {
		const db = createMockDB();

		await setReplyToAddress(db, "tenant-1", "");

		const sql = vi.mocked(db.prepare).mock.calls[0]?.[0] as string;
		expect(sql).toContain("DELETE FROM site_settings");
	});
});
