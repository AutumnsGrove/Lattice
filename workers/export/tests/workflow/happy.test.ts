import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { applySchema } from "./apply-schema";
import { downloadArchive, readExport, seedSite, startExport } from "./harness";

beforeAll(async () => {
	await applySchema();
}, 120_000);

/**
 * Export V4's happy path, asserted where it matters: a zip that opens.
 *
 * The old suite mocked R2 and asserted that a mock was called. This one runs the
 * real workflow against real D1 and R2, then unzips the bytes.
 */
describe("happy", () => {
	it("packs posts, pages and images into an archive that opens", async () => {
		const site = await seedSite({ posts: 3, pages: 2, images: 2 });

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
		});

		const started = await startExport(site, { deliveryMethod: "download" });
		expect(started.status).toBe(201);
		expect(started.body.exportId).toBeTruthy();

		const exportId = started.body.exportId as string;

		const instances = await introspector.get();
		expect(instances).toHaveLength(1);
		await expect(instances[0].waitForStatus("complete")).resolves.not.toThrow();

		const row = await env.DB.prepare(`SELECT * FROM storage_exports WHERE id = ?`)
			.bind(exportId)
			.first<{
				status: string;
				r2_key: string | null;
				file_size_bytes: number | null;
				item_counts: string | null;
				progress: number;
				items_done: number;
				completed_at: number | null;
			}>();

		expect(row?.status).toBe("complete");
		expect(row?.progress).toBe(100);
		expect(row?.r2_key).toBeTruthy();
		expect(row?.file_size_bytes).toBeGreaterThan(0);
		expect(row?.completed_at).toBeTruthy();

		const zip = await downloadArchive(row!.r2_key as string);
		const names = Object.keys(zip);

		// Every expected entry, with the counts in the row matching the archive.
		for (let i = 0; i < 3; i += 1) expect(names).toContain(`posts/post-${i}.md`);
		for (let i = 0; i < 2; i += 1) expect(names).toContain(`pages/page-${i}.md`);
		expect(names.filter((n) => n.startsWith("images/"))).toHaveLength(2);
		expect(names).toEqual(
			expect.arrayContaining(["README.md", "manifest.json", "content-index.json"]),
		);

		const counts = JSON.parse(row!.item_counts as string);
		expect(counts).toEqual({ posts: 3, pages: 2, images: 2 });
		expect(row!.items_done).toBe(7);

		// Frontmatter is real, and the body is the writer's markdown.
		const post = new TextDecoder().decode(zip["posts/post-0.md"]);
		expect(post.startsWith("---\n")).toBe(true);
		expect(post).toContain('title: "Post 0"');
		expect(post).toContain("Body of post 0.");

		// Images are the original bytes, not a re-encode.
		const imageEntry = names.find((n) => n.startsWith("images/")) as string;
		const original = site.imageBytes.get(site.imageKeys[0]) as Uint8Array;
		expect(zip[imageEntry].byteLength).toBe(original.byteLength);
		expect(zip[imageEntry][0]).toBe(original[0]);

		// And the row the page reads says the same thing.
		const view = await readExport(exportId);
		expect(view.status).toBe("complete");
		expect(view.progress).toBe(100);
	});

	it("produces a valid archive for a site with no content at all", async () => {
		const site = await seedSite({ posts: 0, pages: 0, images: 0 });

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
		});

		const started = await startExport(site, { deliveryMethod: "download" });
		expect(started.status).toBe(201);

		const [instance] = await introspector.get();
		await expect(instance.waitForStatus("complete")).resolves.not.toThrow();

		const row = await env.DB.prepare(`SELECT r2_key FROM storage_exports WHERE id = ?`)
			.bind(started.body.exportId)
			.first<{ r2_key: string }>();

		const zip = await downloadArchive(row!.r2_key);
		// Empty, not broken: the descriptors still describe a real export.
		expect(Object.keys(zip).sort()).toEqual(["README.md", "content-index.json", "manifest.json"]);
	});

	it("keeps the archive intact when an image is larger than one R2 part", async () => {
		// 9 MiB forces a second multipart part and a short final flush.
		const site = await seedSite({ posts: 1, pages: 0, images: 1, imageSize: 9 * 1024 * 1024 });

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
		});

		const started = await startExport(site, { deliveryMethod: "download" });
		const [instance] = await introspector.get();
		await expect(instance.waitForStatus("complete")).resolves.not.toThrow();

		const row = await env.DB.prepare(`SELECT r2_key FROM storage_exports WHERE id = ?`)
			.bind(started.body.exportId)
			.first<{ r2_key: string }>();

		const zip = await downloadArchive(row!.r2_key);
		const entry = Object.keys(zip).find((n) => n.startsWith("images/")) as string;
		const original = site.imageBytes.get(site.imageKeys[0]) as Uint8Array;

		expect(zip[entry].byteLength).toBe(original.byteLength);
		// Sample across the part boundary, not just at the start.
		expect(zip[entry][0]).toBe(original[0]);
		expect(zip[entry][8 * 1024 * 1024 + 64]).toBe(original[8 * 1024 * 1024 + 64]);
	});

	it("packs a page whose timestamp was stored as text", async () => {
		// #1880, in the shape it actually arrived: the column is INTEGER unix
		// seconds, a writer bound an ISO string, and `updated_at * 1000` threw
		// `RangeError: Invalid time value` — failing the whole export at 5%.
		const site = await seedSite({ posts: 1, pages: 1, images: 0 });
		await env.DB.prepare(`UPDATE pages SET updated_at = ? WHERE tenant_id = ?`)
			.bind("2026-08-20T17:37:25.427Z", site.tenantId)
			.run();

		await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
		await introspector.modifyAll(async (modifier) => {
			await modifier.disableSleeps();
		});

		const started = await startExport(site, { deliveryMethod: "download" });
		expect(started.status).toBe(201);

		const [instance] = await introspector.get();
		await expect(instance.waitForStatus("complete")).resolves.not.toThrow();

		const row = await env.DB.prepare(`SELECT r2_key, status FROM storage_exports WHERE id = ?`)
			.bind(started.body.exportId)
			.first<{ r2_key: string; status: string }>();
		expect(row?.status).toBe("complete");

		const zip = await downloadArchive(row!.r2_key);
		const page = new TextDecoder().decode(zip["pages/page-0.md"]);
		expect(page).toContain('updated_at: "2026-08-20T17:37:25.427Z"');
	});
});
