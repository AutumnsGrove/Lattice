import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, json, signIn, tenantIdFor } from "./harness";

/**
 * Email subscriptions over real requests: hooks, routing, D1, and the auth stub.
 *
 * The unit tests in `src/routes/api/subscriptions/` mock the service and can only
 * prove the route calls it. These go through the built worker, so `locals.tenantId`
 * is set by the subdomain the way production sets it — the value #1859 got wrong.
 */

const READER_EMAIL = "reader@example.test";
const AUTHOR_EMAIL = "author@example.test";

function writeHeaders(tenant: string, cookie: string): Record<string, string> {
	return {
		origin: `https://${tenant}.grove.place`,
		"content-type": "application/json",
		cookie,
	};
}

async function subscribe(tenant: string, cookie: string, targetTenantId: string) {
	return json<{ success?: boolean; subscribed?: boolean; created?: boolean }>(
		`/api/subscriptions/${targetTenantId}`,
		{
			tenant,
			cookie,
			method: "POST",
			headers: writeHeaders(tenant, cookie),
			body: JSON.stringify({ timezone: "Europe/London" }),
		},
	);
}

async function subscriptionRow(targetTenantId: string, userId: string) {
	return env.DB.prepare(
		`SELECT email, timezone FROM subscriptions WHERE target_tenant_id = ? AND user_id = ?`,
	)
		.bind(targetTenantId, userId)
		.first<{ email: string; timezone: string }>();
}

/** A tenant whose ID is a slug, the shape onboarding does not create. */
async function createSlugTenant(ownerEmail: string): Promise<{ subdomain: string; id: string }> {
	const suffix = crypto.randomUUID().slice(0, 8);
	const id = `legacy-grove-${suffix}`;
	const subdomain = `legacy-${suffix}`;
	const now = Math.floor(Date.now() / 1000);

	await env.DB.prepare(
		`INSERT INTO tenants (id, subdomain, display_name, email, plan, theme, active, created_at, updated_at)
		 VALUES (?, ?, 'Legacy Grove', ?, 'seedling', 'default', 1, ?, ?)`,
	)
		.bind(id, subdomain, ownerEmail, now, now)
		.run();

	return { subdomain, id };
}

describe("POST /api/subscriptions/[tenantId]", () => {
	it("subscribes a signed-in reader to another grove", async () => {
		const target = await createTenant({ ownerEmail: AUTHOR_EMAIL });
		const targetId = await tenantIdFor(target);
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await signIn(undefined, { id: userId, email: READER_EMAIL });

		const response = await subscribe(target, cookie, targetId);

		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ success: true, subscribed: true, created: true });
		expect(await subscriptionRow(targetId, userId)).toMatchObject({
			email: READER_EMAIL,
			timezone: "Europe/London",
		});
	});

	it("subscribes to a grove whose ID is not a UUID", async () => {
		const { subdomain, id } = await createSlugTenant(AUTHOR_EMAIL);
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await signIn(undefined, { id: userId, email: READER_EMAIL });

		const response = await subscribe(subdomain, cookie, id);

		expect(response.status).toBe(200);
		expect(await subscriptionRow(id, userId)).not.toBeNull();
	});

	it("refuses a reader their own grove", async () => {
		const own = await createTenant({ ownerEmail: READER_EMAIL });
		const ownId = await tenantIdFor(own);
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await signIn(undefined, { id: userId, email: READER_EMAIL });

		const response = await subscribe(own, cookie, ownId);

		expect(response.status).toBe(400);
		expect(await subscriptionRow(ownId, userId)).toBeNull();
	});

	it("returns 404 for a grove that does not exist", async () => {
		const { subdomain } = await createSlugTenant(AUTHOR_EMAIL);
		const cookie = await signIn(undefined, { email: READER_EMAIL });

		const response = await subscribe(subdomain, cookie, "no-such-grove");

		expect(response.status).toBe(404);
	});

	it("rejects a signed-out reader", async () => {
		const target = await createTenant({ ownerEmail: AUTHOR_EMAIL });
		const targetId = await tenantIdFor(target);

		const response = await subscribe(target, "", targetId);

		expect(response.status).toBe(401);
	});
});

describe("GET and DELETE /api/subscriptions/[tenantId]", () => {
	it("reports the subscription it just created, then removes it", async () => {
		const target = await createTenant({ ownerEmail: AUTHOR_EMAIL });
		const targetId = await tenantIdFor(target);
		const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
		const cookie = await signIn(undefined, { id: userId, email: READER_EMAIL });

		expect((await subscribe(target, cookie, targetId)).status).toBe(200);

		const before = await json<{ subscribed: boolean }>(`/api/subscriptions/${targetId}`, {
			tenant: target,
			cookie,
		});
		expect(before.body.subscribed).toBe(true);

		const removed = await json<{ subscribed: boolean; removed: boolean }>(
			`/api/subscriptions/${targetId}`,
			{
				tenant: target,
				cookie,
				method: "DELETE",
				headers: writeHeaders(target, cookie),
			},
		);
		expect(removed.status).toBe(200);
		expect(removed.body).toMatchObject({ subscribed: false, removed: true });
		expect(await subscriptionRow(targetId, userId)).toBeNull();
	});
});
