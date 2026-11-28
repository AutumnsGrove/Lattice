import { beforeAll, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { applySchema } from "./apply-schema";
import { seedSite, startExport } from "./harness";

beforeAll(async () => {
	await applySchema();
}, 120_000);

/**
 * The boundary. This worker has no public route, but it is reachable from every
 * worker bound to it, so the things worth refusing are worth proving refused —
 * especially the ones that would spend real money (a second export, an export of
 * something the system cannot deliver).
 */
describe("bad", () => {
	it("refuses a start with no verified identity", async () => {
		const response = await exports.default.fetch("https://export/exports", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ mode: "blog" }),
		});

		expect(response.status).toBe(400);
		const body = (await response.json()) as { error: string; code: string };
		expect(body.code).toBe("GROVE-API-042");
	});

	it("refuses a request for files it cannot produce", async () => {
		const site = await seedSite({ posts: 1, pages: 0, images: 0 });
		const started = await startExport(site, { mode: "files" });

		expect(started.status).toBe(400);
		expect(started.body.error).toContain("Stored files cannot be exported yet");
	});

	it("refuses a second export while one is active", async () => {
		const site = await seedSite({ posts: 1, pages: 0, images: 0 });

		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			`INSERT INTO storage_exports
         (id, tenant_id, user_email, include_images, delivery_method, status, progress, mode, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, 1, 'download', 'assembling', 40, 'blog', ?, ?, ?)`,
		)
			.bind(crypto.randomUUID(), site.tenantId, "someone@example.com", now, now, now + 3600)
			.run();

		const second = await startExport(site);
		expect(second.status).toBe(409);
		expect(second.body.code).toBe("GROVE-API-058");
		// The active export's id comes back so the page can show it instead of
		// leaving the Wanderer with a refusal and no destination.
		expect((second.body as { exportId?: string }).exportId).toBeTruthy();
	});

	it("404s an export id that never existed", async () => {
		const response = await exports.default.fetch(`https://export/exports/${crypto.randomUUID()}`);
		expect(response.status).toBe(404);
	});

	it("404s a cancel for an export id that never existed", async () => {
		const response = await exports.default.fetch(
			`https://export/exports/${crypto.randomUUID()}/cancel`,
			{ method: "POST" },
		);
		expect(response.status).toBe(404);
	});

	it("refuses to cancel an export that already finished", async () => {
		const site = await seedSite({ posts: 0, pages: 0, images: 0 });
		const now = Math.floor(Date.now() / 1000);
		const exportId = crypto.randomUUID();

		await env.DB.prepare(
			`INSERT INTO storage_exports
         (id, tenant_id, user_email, include_images, delivery_method, status, progress, mode, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, 1, 'download', 'complete', 100, 'blog', ?, ?, ?)`,
		)
			.bind(exportId, site.tenantId, "someone@example.com", now, now, now + 3600)
			.run();

		const response = await exports.default.fetch(`https://export/exports/${exportId}/cancel`, {
			method: "POST",
		});

		expect(response.status).toBe(409);
		const body = (await response.json()) as { message: string };
		expect(body.message).toContain("already complete");
	});

	it("404s an unknown path", async () => {
		const response = await exports.default.fetch("https://export/exports/not-a-route");
		expect(response.status).toBe(404);
	});
});
