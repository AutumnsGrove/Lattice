import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, json, signIn, tenantIdFor } from "./harness";

/**
 * What publishing tells subscribers (#1857).
 *
 * The digest worker reads `pending_notifications`; nothing wrote to it after the
 * Great Refactor removed Meadow's FeedQueue consumer, which is the only reason a
 * subscriber has never received a mail. These are the writes, through the real
 * worker and the real D1 the cron will read.
 *
 * The decision from the issue: only a first publish is news. Republishing a live
 * post bumps `published_at` for recency but must not email everyone again.
 */

const OWNER_EMAIL = "owner@example.test";

async function authorTenant() {
	const tenant = await createTenant({ ownerEmail: OWNER_EMAIL });
	const cookie = await signIn(undefined, { email: OWNER_EMAIL });
	return { tenant, cookie, tenantId: await tenantIdFor(tenant) };
}

function writeHeaders(tenant: string): Record<string, string> {
	return {
		origin: `https://${tenant}.grove.place`,
		"content-type": "application/json",
	};
}

async function createBloom(
	tenant: string,
	cookie: string,
	bloom: { title: string; markdown_content: string; status?: "draft" | "published" },
) {
	return json<{ success?: boolean; slug?: string; error?: string }>("/api/blooms", {
		tenant,
		cookie,
		method: "POST",
		headers: writeHeaders(tenant),
		body: JSON.stringify(bloom),
	});
}

async function updateBloom(
	tenant: string,
	cookie: string,
	slug: string,
	bloom: Record<string, unknown>,
) {
	return json<{ success?: boolean; slug?: string; error?: string }>(`/api/blooms/${slug}`, {
		tenant,
		cookie,
		method: "PUT",
		headers: writeHeaders(tenant),
		body: JSON.stringify(bloom),
	});
}

interface PendingRow {
	post_slug: string;
	post_title: string;
	post_excerpt: string | null;
	tenant_name: string;
	tenant_subdomain: string;
	published_at: number;
}

async function pendingFor(tenantId: string): Promise<PendingRow[]> {
	const result = await env.DB.prepare(
		`SELECT post_slug, post_title, post_excerpt, tenant_name, tenant_subdomain, published_at
		 FROM pending_notifications WHERE target_tenant_id = ? ORDER BY published_at`,
	)
		.bind(tenantId)
		.all<PendingRow>();
	return result.results ?? [];
}

/** Pretend the digest ran and cleared the queue, so a later publish can queue again. */
async function clearPending(tenantId: string) {
	await env.DB.prepare(`DELETE FROM pending_notifications WHERE target_tenant_id = ?`)
		.bind(tenantId)
		.run();
}

describe("publishing queues the digest", () => {
	it("records one row when a post is created as published", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();

		const created = await createBloom(tenant, cookie, {
			title: "The First Post",
			markdown_content: "words for the subscribers",
			status: "published",
		});
		expect(created.status).toBe(200);

		const pending = await pendingFor(tenantId);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			post_slug: created.body.slug,
			post_title: "The First Post",
			tenant_subdomain: tenant,
			tenant_name: "Test Grove",
		});
		expect(pending[0].published_at).toBeGreaterThan(0);
	});

	it("records one row when a draft goes live", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();

		const draft = await createBloom(tenant, cookie, {
			title: "Written Quietly",
			markdown_content: "not yet",
		});
		expect(await pendingFor(tenantId)).toHaveLength(0);

		const published = await updateBloom(tenant, cookie, draft.body.slug!, {
			title: "Written Quietly",
			markdown_content: "now it is ready",
			status: "published",
		});
		expect(published.status).toBe(200);

		const pending = await pendingFor(tenantId);
		expect(pending).toHaveLength(1);
		expect(pending[0].post_slug).toBe(draft.body.slug);
	});

	it("queues nothing when a live post is republished", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();

		const created = await createBloom(tenant, cookie, {
			title: "Already Out There",
			markdown_content: "first version",
			status: "published",
		});

		// The digest ran and cleared the queue.
		await clearPending(tenantId);

		const republished = await updateBloom(tenant, cookie, created.body.slug!, {
			title: "Already Out There",
			markdown_content: "second version, still the same post",
			status: "published",
			republish: true,
		});
		expect(republished.status).toBe(200);

		expect(await pendingFor(tenantId)).toHaveLength(0);
	});

	it("does not queue the same post twice while it is waiting", async () => {
		const { tenant, cookie, tenantId } = await authorTenant();

		await createBloom(tenant, cookie, {
			title: "One Post",
			markdown_content: "one body",
			status: "published",
		});
		// A save that arrives while the first row is still pending. `republish` is
		// not set, so this is an edit, not an announcement.
		const slug = (await pendingFor(tenantId))[0].post_slug;
		await updateBloom(tenant, cookie, slug, {
			title: "One Post",
			markdown_content: "one body, edited",
			status: "published",
		});

		expect(await pendingFor(tenantId)).toHaveLength(1);
	});
});
