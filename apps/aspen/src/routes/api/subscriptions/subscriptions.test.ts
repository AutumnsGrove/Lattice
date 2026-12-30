/**
 * Subscriptions API Tests
 *
 * Tests POST (subscribe), DELETE (unsubscribe), and GET (check status) endpoints.
 * Mocks the subscriptions service at the boundary.
 *
 * User-scoped: endpoints use locals.user.id directly.
 */

import { resetCloudflareEnv } from "@autumnsgrove/infra/testing/cloudflare-workers";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST, DELETE, GET } from "./[tenantId]/+server";

// ── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("@autumnsgrove/lattice/platform/threshold/factory", () => ({
	createThreshold: vi.fn(() => null),
}));

vi.mock("@autumnsgrove/lattice/platform/threshold/sveltekit", () => ({
	thresholdCheck: vi.fn(),
}));

vi.mock("@autumnsgrove/lattice/server/services/subscriptions", () => ({
	getSubscriptionTarget: vi.fn(),
	subscribe: vi.fn(),
	unsubscribe: vi.fn(),
	isSubscribed: vi.fn(),
}));

import {
	getSubscriptionTarget,
	subscribe,
	unsubscribe,
	isSubscribed,
} from "@autumnsgrove/lattice/server/services/subscriptions";

// ── Helpers ─────────────────────────────────────────────────────────────────

const TEST_USER = { id: "user-1", email: "test@example.com" };
const VALID_TENANT_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";

/** The grove being visited, owned by someone other than TEST_USER. */
const OTHER_GROVE = {
	id: VALID_TENANT_ID,
	name: "Dante's Grove",
	ownerEmail: "dante@example.com",
};

function createMockDB() {
	return {
		prepare: vi.fn(() => ({
			bind: vi.fn().mockReturnThis(),
			all: vi.fn().mockResolvedValue({ results: [] }),
			first: vi.fn().mockResolvedValue(null),
			run: vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } }),
		})),
	};
}

function createPOSTEvent(
	tenantId: string,
	db: ReturnType<typeof createMockDB>,
	user = TEST_USER,
	body: Record<string, unknown> = {},
) {
	return {
		params: { tenantId },
		request: new Request("https://example.com/api/subscriptions/" + tenantId, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		platform: { env: resetCloudflareEnv({ DB: db }) },
		// Production shape: the grove being served *is* the target. The old tests
		// passed a made-up "user-own-tenant" here, which is a value
		// `hooks.server.ts` never produces — that is why #1859 passed CI.
		locals: { user, tenantId },
	} as unknown as Parameters<typeof POST>[0];
}

function createDELETEEvent(
	tenantId: string,
	db: ReturnType<typeof createMockDB>,
	user = TEST_USER,
) {
	return {
		params: { tenantId },
		platform: { env: resetCloudflareEnv({ DB: db }) },
		locals: { user },
	} as unknown as Parameters<typeof DELETE>[0];
}

function createGETEvent(tenantId: string, db: ReturnType<typeof createMockDB>, user = TEST_USER) {
	return {
		params: { tenantId },
		platform: { env: resetCloudflareEnv({ DB: db }) },
		locals: { user },
	} as unknown as Parameters<typeof GET>[0];
}

// ── POST /api/subscriptions/[tenantId] ─────────────────────────────────────

describe("POST /api/subscriptions/[tenantId]", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getSubscriptionTarget).mockResolvedValue(OTHER_GROVE);
	});

	it("should subscribe and return success", async () => {
		vi.mocked(subscribe).mockResolvedValue({ created: true });

		const db = createMockDB();
		const response = await POST(createPOSTEvent(VALID_TENANT_ID, db));
		const data = (await response.json()) as any;

		expect(response.status).toBe(200);
		expect(data.success).toBe(true);
		expect(data.subscribed).toBe(true);
		expect(data.created).toBe(true);
	});

	it("should subscribe to the grove being visited (#1859)", async () => {
		vi.mocked(subscribe).mockResolvedValue({ created: true });

		const db = createMockDB();
		const event = createPOSTEvent(VALID_TENANT_ID, db);
		// `locals.tenantId` is the served grove, so it equals the target on every
		// real subscribe. This is the case the old guard rejected.
		expect(event.locals.tenantId).toBe(VALID_TENANT_ID);

		const response = await POST(event);
		expect(response.status).toBe(200);
		expect(subscribe).toHaveBeenCalledWith(
			db,
			"user-1",
			"test@example.com",
			VALID_TENANT_ID,
			expect.any(String),
		);
	});

	it("should accept a tenant id that is not a UUID", async () => {
		const slugTenantId = "legacy-slug-grove";
		vi.mocked(getSubscriptionTarget).mockResolvedValue({
			id: slugTenantId,
			name: "Legacy Grove",
			ownerEmail: "legacy@example.com",
		});
		vi.mocked(subscribe).mockResolvedValue({ created: true });

		const db = createMockDB();
		const response = await POST(createPOSTEvent(slugTenantId, db));

		expect(response.status).toBe(200);
		expect(subscribe).toHaveBeenCalledWith(
			db,
			"user-1",
			"test@example.com",
			slugTenantId,
			expect.any(String),
		);
	});

	it("should pass timezone from request body", async () => {
		vi.mocked(subscribe).mockResolvedValue({ created: true });

		const db = createMockDB();
		await POST(createPOSTEvent(VALID_TENANT_ID, db, TEST_USER, { timezone: "Europe/London" }));

		expect(subscribe).toHaveBeenCalledWith(
			db,
			"user-1",
			"test@example.com",
			VALID_TENANT_ID,
			"Europe/London",
		);
	});

	it("should reject unauthenticated requests", async () => {
		const db = createMockDB();
		const event = createPOSTEvent(VALID_TENANT_ID, db, null as any);

		await expect(POST(event)).rejects.toMatchObject({ status: 401 });
	});

	it("should reject a grove that does not exist", async () => {
		vi.mocked(getSubscriptionTarget).mockResolvedValue(null);

		const db = createMockDB();
		const event = createPOSTEvent("no-such-grove", db);

		await expect(POST(event)).rejects.toMatchObject({ status: 404 });
		expect(subscribe).not.toHaveBeenCalled();
	});

	it("should prevent subscribing to your own grove", async () => {
		vi.mocked(getSubscriptionTarget).mockResolvedValue({
			id: VALID_TENANT_ID,
			name: "Test Grove",
			ownerEmail: TEST_USER.email,
		});

		const db = createMockDB();
		const event = createPOSTEvent(VALID_TENANT_ID, db);

		await expect(POST(event)).rejects.toMatchObject({ status: 400 });
		expect(subscribe).not.toHaveBeenCalled();
	});

	it("should treat the owner email case-insensitively", async () => {
		vi.mocked(getSubscriptionTarget).mockResolvedValue({
			id: VALID_TENANT_ID,
			name: "Test Grove",
			ownerEmail: "TEST@Example.COM",
		});

		const db = createMockDB();
		const event = createPOSTEvent(VALID_TENANT_ID, db);

		await expect(POST(event)).rejects.toMatchObject({ status: 400 });
	});

	it("should handle idempotent subscription (already exists)", async () => {
		vi.mocked(subscribe).mockResolvedValue({ created: false });

		const db = createMockDB();
		const response = await POST(createPOSTEvent(VALID_TENANT_ID, db));
		const data = (await response.json()) as any;

		expect(response.status).toBe(200);
		expect(data.created).toBe(false);
	});
});

// ── DELETE /api/subscriptions/[tenantId] ────────────────────────────────────

describe("DELETE /api/subscriptions/[tenantId]", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should unsubscribe and return success", async () => {
		vi.mocked(unsubscribe).mockResolvedValue(true);

		const db = createMockDB();
		const response = await DELETE(createDELETEEvent(VALID_TENANT_ID, db));
		const data = (await response.json()) as any;

		expect(response.status).toBe(200);
		expect(data.success).toBe(true);
		expect(data.subscribed).toBe(false);
	});

	it("should reject unauthenticated requests", async () => {
		const db = createMockDB();
		const event = createDELETEEvent(VALID_TENANT_ID, db, null as any);

		await expect(DELETE(event)).rejects.toMatchObject({ status: 401 });
	});

	it("should accept a tenant id that is not a UUID", async () => {
		vi.mocked(unsubscribe).mockResolvedValue(true);

		const db = createMockDB();
		const response = await DELETE(createDELETEEvent("legacy-slug-grove", db));

		expect(response.status).toBe(200);
		expect(unsubscribe).toHaveBeenCalledWith(db, "user-1", "legacy-slug-grove");
	});

	it("should call unsubscribe with user ID and tenant ID", async () => {
		vi.mocked(unsubscribe).mockResolvedValue(true);

		const db = createMockDB();
		await DELETE(createDELETEEvent(VALID_TENANT_ID, db));

		expect(unsubscribe).toHaveBeenCalledWith(db, "user-1", VALID_TENANT_ID);
	});
});

// ── GET /api/subscriptions/[tenantId] ──────────────────────────────────────

describe("GET /api/subscriptions/[tenantId]", () => {
	beforeEach(() => vi.clearAllMocks());

	it("should return subscribed=true when subscribed", async () => {
		vi.mocked(isSubscribed).mockResolvedValue(true);

		const db = createMockDB();
		const response = await GET(createGETEvent(VALID_TENANT_ID, db));
		const data = (await response.json()) as any;

		expect(response.status).toBe(200);
		expect(data.subscribed).toBe(true);
	});

	it("should return subscribed=false when not subscribed", async () => {
		vi.mocked(isSubscribed).mockResolvedValue(false);

		const db = createMockDB();
		const response = await GET(createGETEvent(VALID_TENANT_ID, db));
		const data = (await response.json()) as any;

		expect(response.status).toBe(200);
		expect(data.subscribed).toBe(false);
	});

	it("should reject unauthenticated requests", async () => {
		const db = createMockDB();
		const event = createGETEvent(VALID_TENANT_ID, db, null as any);

		await expect(GET(event)).rejects.toMatchObject({ status: 401 });
	});

	it("should accept a tenant id that is not a UUID", async () => {
		vi.mocked(isSubscribed).mockResolvedValue(false);

		const db = createMockDB();
		const response = await GET(createGETEvent("legacy-slug-grove", db));

		expect(response.status).toBe(200);
		expect(isSubscribed).toHaveBeenCalledWith(db, "user-1", "legacy-slug-grove");
	});

	it("should call isSubscribed with user ID and tenant ID", async () => {
		vi.mocked(isSubscribed).mockResolvedValue(false);

		const db = createMockDB();
		await GET(createGETEvent(VALID_TENANT_ID, db));

		expect(isSubscribed).toHaveBeenCalledWith(db, "user-1", VALID_TENANT_ID);
	});
});
