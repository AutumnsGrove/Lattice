import { beforeAll, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { applySchema } from "./apply-schema";
import { downloadArchive, seedSite, startExport } from "./harness";
import type { Catalog } from "../../src/types";

beforeAll(async () => {
	await applySchema();
}, 120_000);

/**
 * The cases that used to be silent.
 *
 * Every one of these was, at some point, a `storage_exports` row with progress 0
 * and a message that told the Wanderer nothing: a missing image, a step that
 * died, a cancel that didn't, a post that vanished mid-flight. The point of the
 * suite is that each one now says what happened.
 */
describe("sad", () => {
	it("completes, and names what it could not include, when an image is missing", async () => {
		const site = await seedSite({ posts: 1, pages: 0, images: 2 });

		// The row survives the object — a deleted image in R2, a media record left
		// behind. This is the real shape of the bug, not a hypothetical.
		await env.IMAGES.delete(site.imageKeys[1]);

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
		});

		const started = await startExport(site);
		const [instance] = await introspector.get();
		await expect(instance.waitForStatus("complete")).resolves.not.toThrow();

		const row = await env.DB.prepare(
			`SELECT r2_key, item_counts, skipped_images FROM storage_exports WHERE id = ?`,
		)
			.bind(started.body.exportId)
			.first<{ r2_key: string; item_counts: string; skipped_images: string | null }>();

		// The export is honest about both numbers: one image packed, one named.
		expect(JSON.parse(row!.item_counts)).toEqual({ posts: 1, pages: 0, images: 1 });
		const skipped = JSON.parse(row!.skipped_images as string) as string[];
		expect(skipped).toHaveLength(1);
		expect(skipped[0]).toMatch(/^images\/photo-1/);

		const zip = await downloadArchive(row!.r2_key);
		const readme = new TextDecoder().decode(zip["README.md"]);
		expect(readme).toContain("What could not be included");
		expect(readme).toContain("photo-1");
	});

	it("fails with the real reason, and leaves nothing downloadable", async () => {
		const site = await seedSite({ posts: 1, pages: 0, images: 1 });

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
			// `assemble` retries twice, so three failures exhaust it.
			await modifier.mockStepError({ name: "assemble" }, new Error("R2 said no"), 3);
		});

		const started = await startExport(site);
		const [instance] = await introspector.get();
		await expect(instance.waitForStatus("errored")).resolves.not.toThrow();

		const row = await env.DB.prepare(
			`SELECT status, error_message, r2_key FROM storage_exports WHERE id = ?`,
		)
			.bind(started.body.exportId)
			.first<{ status: string; error_message: string; r2_key: string | null }>();

		expect(row?.status).toBe("failed");
		// The message the Wanderer sees is the one that actually happened.
		expect(row?.error_message).toContain("R2 said no");
		expect(row?.r2_key).toBeNull();

		// No half-written archive lying around to be downloaded later.
		const leftovers = await env.EXPORTS_BUCKET.list({
			prefix: `exports/${site.tenantId}/${started.body.exportId}/`,
		});
		expect(leftovers.objects).toHaveLength(0);
	});

	it("survives a post disappearing between the catalog and the archive", async () => {
		const site = await seedSite({ posts: 2, pages: 0, images: 0 });

		const realPost = await env.DB.prepare(`SELECT id, slug FROM posts WHERE tenant_id = ? LIMIT 1`)
			.bind(site.tenantId)
			.first<{ id: string; slug: string }>();

		// A catalog that knows about a post the database no longer has — exactly
		// what a delete between steps looks like from `assemble`'s side.
		const catalog: Catalog = {
			tenantId: site.tenantId,
			posts: [
				{
					id: realPost!.id,
					slug: realPost!.slug,
					title: "Post 0",
					tags: "[]",
					status: "published",
					publishedAt: null,
				},
				{
					id: crypto.randomUUID(),
					slug: "deleted-post",
					title: "Deleted",
					tags: "[]",
					status: "published",
					publishedAt: null,
				},
			],
			pages: [],
			media: [],
			totals: { posts: 2, pages: 0, images: 0, bytes: 0 },
		};

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
			await modifier.mockStepResult({ name: "catalog" }, catalog);
		});

		const started = await startExport(site);
		const [instance] = await introspector.get();
		await expect(instance.waitForStatus("complete")).resolves.not.toThrow();

		const row = await env.DB.prepare(
			`SELECT r2_key, item_counts, skipped_images FROM storage_exports WHERE id = ?`,
		)
			.bind(started.body.exportId)
			.first<{ r2_key: string; item_counts: string; skipped_images: string | null }>();

		// Still a valid archive, with the surviving post and the absence recorded.
		expect(JSON.parse(row!.item_counts)).toEqual({ posts: 1, pages: 0, images: 0 });
		expect(JSON.parse(row!.skipped_images as string)).toContain("posts/deleted-post.md");

		const zip = await downloadArchive(row!.r2_key);
		expect(Object.keys(zip)).toContain(`posts/${realPost!.slug}.md`);
		expect(Object.keys(zip)).not.toContain("posts/deleted-post.md");
	});

	it("aborts a live multipart upload when cancelled", async () => {
		const site = await seedSite({ posts: 0, pages: 0, images: 0 });
		const exportId = crypto.randomUUID();
		const key = `exports/${site.tenantId}/${exportId}/grove-export-partial.zip`;

		// A real multipart upload, mid-flight, as `assemble` would leave it.
		const upload = await env.EXPORTS_BUCKET.createMultipartUpload(key);
		await upload.uploadPart(1, new Uint8Array(5 * 1024 * 1024));

		const now = Math.floor(Date.now() / 1000);
		await env.DB.prepare(
			`INSERT INTO storage_exports
         (id, tenant_id, user_email, include_images, delivery_method, status, progress,
          mode, r2_key, upload_id, created_at, updated_at, expires_at)
       VALUES (?, ?, 'someone@example.com', 1, 'download', 'assembling', 40, 'blog', ?, ?, ?, ?, ?)`,
		)
			.bind(exportId, site.tenantId, key, upload.uploadId, now, now, now + 3600)
			.run();

		const response = await exports.default.fetch(`https://export/exports/${exportId}/cancel`, {
			method: "POST",
		});
		expect(response.status).toBe(200);

		const row = await env.DB.prepare(`SELECT status, upload_id FROM storage_exports WHERE id = ?`)
			.bind(exportId)
			.first<{ status: string; upload_id: string | null }>();

		expect(row?.status).toBe("cancelled");
		expect(row?.upload_id).toBeNull();

		// The parts are gone, not orphaned until R2's seven-day sweep.
		expect(await env.EXPORTS_BUCKET.head(key)).toBeNull();
		await expect(
			env.EXPORTS_BUCKET.resumeMultipartUpload(key, upload.uploadId).complete([]),
		).rejects.toThrow();
	});
});

describe("sad", () => {
	it("a late progress write cannot resurrect a cancelled export", async () => {
		const site = await seedSite({ posts: 0, pages: 0, images: 0 });
		const exportId = crypto.randomUUID();
		const now = Math.floor(Date.now() / 1000);

		await env.DB.prepare(
			`INSERT INTO storage_exports
         (id, tenant_id, user_email, include_images, delivery_method, status, progress, mode, created_at, updated_at, expires_at)
       VALUES (?, ?, 'someone@example.com', 1, 'download', 'cancelled', 40, 'blog', ?, ?, ?)`,
		)
			.bind(exportId, site.tenantId, now, now, now + 3600)
			.run();

		// What a step in flight would do after the cancel landed.
		const { reportProgress, recordUpload, failExport } = await import("../../src/rows");
		await reportProgress(env.DB, exportId, { status: "assembling", progress: 60 });
		await recordUpload(env.DB, exportId, "upload-1", "exports/x/y.zip", "assembling");
		await failExport(env.DB, exportId, "late failure");

		const row = await env.DB.prepare(
			`SELECT status, progress, upload_id, error_message FROM storage_exports WHERE id = ?`,
		)
			.bind(exportId)
			.first<{
				status: string;
				progress: number;
				upload_id: string | null;
				error_message: string | null;
			}>();

		// Cancelled stays cancelled: the page must not show a job nobody can stop.
		expect(row?.status).toBe("cancelled");
		expect(row?.progress).toBe(40);
		expect(row?.upload_id).toBeNull();
		expect(row?.error_message).toBeNull();
	});

	it("a cancel that loses the race does not overwrite a finished export", async () => {
		const site = await seedSite({ posts: 0, pages: 0, images: 0 });
		const exportId = crypto.randomUUID();
		const now = Math.floor(Date.now() / 1000);

		await env.DB.prepare(
			`INSERT INTO storage_exports
         (id, tenant_id, user_email, include_images, delivery_method, status, progress,
          mode, r2_key, created_at, updated_at, expires_at)
       VALUES (?, ?, 'someone@example.com', 1, 'download', 'complete', 100, 'blog', ?, ?, ?, ?)`,
		)
			.bind(exportId, site.tenantId, "exports/x/y.zip", now, now, now + 3600)
			.run();

		const { cancelExport } = await import("../../src/rows");
		expect(await cancelExport(env.DB, exportId)).toBe(false);

		const row = await env.DB.prepare(
			`SELECT status, progress, r2_key FROM storage_exports WHERE id = ?`,
		)
			.bind(exportId)
			.first<{ status: string; progress: number; r2_key: string | null }>();

		// The archive still has a row pointing at it.
		expect(row?.status).toBe("complete");
		expect(row?.progress).toBe(100);
		expect(row?.r2_key).toBe("exports/x/y.zip");
	});
});
