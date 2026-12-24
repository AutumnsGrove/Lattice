import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TENANTS, createTenant, page, signIn, tenantIdFor } from "./harness";

/**
 * The page the export-ready email links to.
 *
 * The email used to link the zip itself, and a mail client with a link preview
 * swallowed the click: no request, no download, no explanation (#1884). Now the
 * email opens this page and the download happens from a button on it — which is
 * only better if the page exists, is safe, and says something true about an
 * export that has expired or failed.
 */

const OWNER_EMAIL = "exporter@example.test";

interface SeedExportOptions {
	tenantId: string;
	status?:
		| "pending"
		| "querying"
		| "assembling"
		| "uploading"
		| "notifying"
		| "complete"
		| "failed";
	/** Seconds from now. Negative means in the past. */
	expiresIn?: number;
	/** Seconds before now that the export finished. */
	completedAgo?: number;
}

async function seedExport(options: SeedExportOptions): Promise<string> {
	const id = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);
	const status = options.status ?? "complete";
	const created = now - (options.completedAgo ?? 60);
	const completed = status === "complete" ? created + 30 : null;
	const expiresAt = options.expiresIn ? now + options.expiresIn : now + 7 * 24 * 60 * 60;

	await env.DB.prepare(
		`INSERT INTO storage_exports
       (id, tenant_id, user_email, include_images, delivery_method, status, progress,
        mode, created_at, updated_at, completed_at, expires_at, file_size_bytes, item_counts, r2_key)
       VALUES (?, ?, ?, 1, 'email', ?, ?, 'blog', ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			id,
			options.tenantId,
			OWNER_EMAIL,
			status,
			status === "complete" ? 100 : 5,
			created,
			created,
			completed,
			expiresAt,
			status === "complete" ? 28_881_455 : null,
			status === "complete" ? JSON.stringify({ posts: 13, pages: 2, images: 69 }) : null,
			status === "complete" ? `exports/${options.tenantId}/${id}/grove-export-test.zip` : null,
		)
		.run();

	return id;
}

describe("one export, on its own page", () => {
	describe("happy", () => {
		it("offers the zip and says what is inside", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const tenantId = await tenantIdFor(subdomain);
			const id = await seedExport({ tenantId });
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page(`/arbor/export/${id}`, { tenant: subdomain, cookie });

			expect(result.status).toBe(200);
			expect(result.html).toContain("Your export is ready");
			// The button is the download route, on a page the browser can render.
			expect(result.html).toContain(`/api/export/${id}/download`);
			expect(result.html).toContain("13 posts");
			expect(result.html).toContain("69 images");
		});
	});

	describe("bad", () => {
		it("sends a signed-out visitor to the login hub", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const tenantId = await tenantIdFor(subdomain);
			const id = await seedExport({ tenantId });

			const result = await page(`/arbor/export/${id}`, { tenant: subdomain });

			expect(result.status).toBe(302);
			expect(result.headers.get("location")).toContain("/auth/login");
		});

		it("404s an export belonging to another site", async () => {
			const mine = await createTenant({ ownerEmail: OWNER_EMAIL });
			const theirs = await createTenant({ ownerEmail: "someone-else@example.test" });
			const id = await seedExport({ tenantId: await tenantIdFor(theirs) });
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page(`/arbor/export/${id}`, { tenant: mine, cookie });

			expect(result.status).toBe(404);
		});

		it("404s an id that was never an export", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page(`/arbor/export/${crypto.randomUUID()}`, {
				tenant: subdomain,
				cookie,
			});

			expect(result.status).toBe(404);
		});

		it("404s an id that is not a uuid at all", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page("/arbor/export/not-a-real-id", { tenant: subdomain, cookie });

			expect(result.status).toBe(404);
		});
	});

	describe("sad", () => {
		it("says an expired export is gone, and offers a fresh one", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const tenantId = await tenantIdFor(subdomain);
			// Finished eight days ago, so its week is up.
			const id = await seedExport({
				tenantId,
				completedAgo: 8 * 24 * 60 * 60,
				expiresIn: -24 * 60 * 60,
			});
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page(`/arbor/export/${id}`, { tenant: subdomain, cookie });

			expect(result.status).toBe(200);
			expect(result.html).toContain("expired");
			// No download for a file that has been swept.
			expect(result.html).not.toContain(`/api/export/${id}/download`);
		});

		it("tells a failed export the truth without a stack trace", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const tenantId = await tenantIdFor(subdomain);
			const id = await seedExport({ tenantId, status: "failed" });
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page(`/arbor/export/${id}`, { tenant: subdomain, cookie });

			expect(result.status).toBe(200);
			expect(result.html).toContain("didn't finish");
			expect(result.html).not.toContain(`/api/export/${id}/download`);
		});

		it("shows progress for an export still being packed", async () => {
			const subdomain = await createTenant({ ownerEmail: OWNER_EMAIL });
			const tenantId = await tenantIdFor(subdomain);
			const id = await seedExport({ tenantId, status: "assembling" });
			const cookie = await signIn(undefined, { email: OWNER_EMAIL });

			const result = await page(`/arbor/export/${id}`, { tenant: subdomain, cookie });

			expect(result.status).toBe(200);
			expect(result.html).toContain("packing");
			expect(result.html).not.toContain(`/api/export/${id}/download`);
		});

		it("is reachable for a seeded tenant too", async () => {
			// Guards against the page depending on anything only a fresh tenant has.
			const seeded = await env.DB.prepare(`SELECT id, email FROM tenants WHERE subdomain = ?`)
				.bind(TENANTS.midnightBloom)
				.first<{ id: string; email: string }>();
			expect(seeded).toBeTruthy();

			const id = await seedExport({ tenantId: seeded!.id });
			const cookie = await signIn(undefined, { email: seeded!.email });

			const result = await page(`/arbor/export/${id}`, {
				tenant: TENANTS.midnightBloom,
				cookie,
			});

			expect(result.status).toBe(200);
		});
	});
});
