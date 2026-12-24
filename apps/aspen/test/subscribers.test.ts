import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, page, request, signIn, tenantIdFor } from "./harness";

/**
 * The author's Subscribers page (#1860).
 *
 * It read `email_signups` filtered on a `tenant_id` column that does not exist, so
 * it 500ed for every author. These run against the real schema — which is the
 * point: a column that isn't there is a failing test, not a 500 in production.
 *
 * `subscriptions` is the list of grove followers. `email_signups` is marketing
 * signups from landing and has no tenant, so it is deliberately not read here.
 */

const OWNER_EMAIL = "owner@example.test";
const READER_EMAIL = "reader@example.test";

async function authorTenant() {
	const tenant = await createTenant({ ownerEmail: OWNER_EMAIL });
	const cookie = await signIn(undefined, { email: OWNER_EMAIL });
	return { tenant, cookie, tenantId: await tenantIdFor(tenant) };
}

async function addSubscriber(tenantId: string, email: string, subscribedAt: number) {
	await env.DB.prepare(
		`INSERT INTO subscriptions (id, user_id, target_tenant_id, email, timezone, preferred_hour, created_at, last_digest_at)
		 VALUES (?, ?, ?, ?, 'Europe/London', 18, ?, ?)`,
	)
		.bind(
			`sub-${crypto.randomUUID().slice(0, 8)}`,
			`user-${crypto.randomUUID().slice(0, 8)}`,
			tenantId,
			email,
			subscribedAt,
			subscribedAt,
		)
		.run();
}

describe("Arbor subscribers page", () => {
	it("loads instead of erroring", async () => {
		const { tenant, cookie } = await authorTenant();

		const response = await page("/arbor/subscribers", { tenant, cookie });

		expect(response.status).toBe(200);
		expect(response.text).toContain("Email Subscribers");
	});

	it("lists the people subscribed to this grove", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();
		await addSubscriber(tenantId, READER_EMAIL, Math.floor(Date.now() / 1000));

		const response = await page("/arbor/subscribers", { tenant, cookie });

		expect(response.status).toBe(200);
		expect(response.text).toContain(READER_EMAIL);
		// The reader's delivery hour and zone are shown, so an author can answer
		// "why did this arrive at 3am my time".
		expect(response.text).toContain("18:00");
		expect(response.text).toContain("Europe/London");
	});

	it("does not show another grove's subscribers", async () => {
		const mine = await authorTenant();
		const theirs = await createTenant({ ownerEmail: "other@example.test" });
		const theirTenantId = await tenantIdFor(theirs);
		const strangerEmail = `stranger-${crypto.randomUUID().slice(0, 6)}@example.test`;
		await addSubscriber(theirTenantId, strangerEmail, Math.floor(Date.now() / 1000));

		const response = await page("/arbor/subscribers", { tenant: mine.tenant, cookie: mine.cookie });

		expect(response.status).toBe(200);
		expect(response.text).not.toContain(strangerEmail);
	});

	it("shows an empty state rather than a blank page", async () => {
		const { tenant, cookie } = await authorTenant();

		const response = await page("/arbor/subscribers", { tenant, cookie });

		expect(response.status).toBe(200);
		expect(response.text).toContain("No subscribers yet");
	});

	it("is not readable by someone who does not own the grove", async () => {
		const { tenant } = await authorTenant();
		const stranger = await signIn(undefined, { email: "stranger@example.test" });

		const response = await page("/arbor/subscribers", { tenant, cookie: stranger });

		expect(response.status).not.toBe(200);
	});
});

describe("the reply-to address (#1865)", () => {
	function saveReplyTo(tenant: string, cookie: string, value: string) {
		return request("/arbor/subscribers?/saveReplyTo", {
			tenant,
			cookie,
			method: "POST",
			headers: {
				origin: `https://${tenant}.grove.place`,
				"content-type": "application/x-www-form-urlencoded",
			},
			body: `replyTo=${encodeURIComponent(value)}`,
		});
	}

	async function storedReplyTo(tenantId: string) {
		const row = await env.DB.prepare(
			`SELECT setting_value FROM site_settings WHERE tenant_id = ? AND setting_key = 'reply_to_email'`,
		)
			.bind(tenantId)
			.first<{ setting_value: string }>();
		return row?.setting_value ?? null;
	}

	it("stores the address an author publishes", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();

		const response = await saveReplyTo(tenant, cookie, "dante@example.com");
		expect(response.status).toBe(200);
		expect(await storedReplyTo(tenantId)).toBe("dante@example.com");

		// And the page reads it back, so the field is filled in next time.
		const loaded = await page("/arbor/subscribers", { tenant, cookie });
		expect(loaded.text).toContain("dante@example.com");
	});

	it("refuses something that is not an address", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();

		const response = await saveReplyTo(tenant, cookie, "not-an-address");
		// Without an `Accept: text/html`, SvelteKit answers a form action with the
		// result as JSON — always 200, with the real status inside, and the action
		// data devalue-serialised, so the message is asserted on the raw body.
		const body = await response.text();
		const result = JSON.parse(body) as { type: string; status?: number };

		expect(result).toMatchObject({ type: "failure", status: 400 });
		expect(body).toContain("look like an email address");
		expect(await storedReplyTo(tenantId)).toBeNull();
	});

	it("clears it when the author empties the field", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();
		await saveReplyTo(tenant, cookie, "dante@example.com");

		const response = await saveReplyTo(tenant, cookie, "");

		expect(response.status).toBe(200);
		expect(await storedReplyTo(tenantId)).toBeNull();
	});
});
