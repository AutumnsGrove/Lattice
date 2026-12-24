import { env, exports } from "cloudflare:workers";
import { unzipSync } from "fflate";

/**
 * The scaffolding a real export needs: a tenant, some content, and a way to ask
 * the worker for one.
 *
 * Everything here goes through the same tables and buckets production uses. The
 * image bytes are arbitrary but *deliberately* larger than the 8 MiB part size in
 * one test, so the multipart boundary is exercised rather than assumed.
 */

export interface SeededSite {
	tenantId: string;
	subdomain: string;
	postCount: number;
	pageCount: number;
	imageCount: number;
	imageKeys: string[];
	imageBytes: Map<string, Uint8Array>;
}

export interface SeedOptions {
	posts?: number;
	pages?: number;
	images?: number;
	/** Size of each seeded image, in bytes. Defaults to a few hundred. */
	imageSize?: number;
	subdomain?: string;
}

export async function seedSite(options: SeedOptions = {}): Promise<SeededSite> {
	const {
		posts = 3,
		pages = 2,
		images = 2,
		imageSize = 512,
		subdomain = `site-${crypto.randomUUID().slice(0, 8)}`,
	} = options;

	const tenantId = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);

	await env.DB.prepare(
		`INSERT INTO tenants (id, subdomain, display_name, email, plan, created_at)
     VALUES (?, ?, ?, ?, 'seedling', ?)`,
	)
		.bind(tenantId, subdomain, subdomain, `${subdomain}@example.com`, now)
		.run();

	for (let i = 0; i < posts; i += 1) {
		await env.DB.prepare(
			`INSERT INTO posts
         (id, tenant_id, slug, title, description, markdown_content, tags, status,
          featured_image, published_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'published', NULL, ?, ?, ?)`,
		)
			.bind(
				crypto.randomUUID(),
				tenantId,
				`post-${i}`,
				`Post ${i}`,
				`Description ${i}`,
				`# Post ${i}\n\nBody of post ${i}.`,
				JSON.stringify(["test", `tag-${i}`]),
				now - i,
				now - i,
				now - i,
			)
			.run();
	}

	for (let i = 0; i < pages; i += 1) {
		await env.DB.prepare(
			`INSERT INTO pages (id, tenant_id, slug, title, description, markdown_content, type, nav_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'page', ?, ?, ?)`,
		)
			.bind(
				crypto.randomUUID(),
				tenantId,
				`page-${i}`,
				`Page ${i}`,
				null,
				`Page ${i} body.`,
				i,
				now,
				now,
			)
			.run();
	}

	const imageKeys: string[] = [];
	const imageBytes = new Map<string, Uint8Array>();

	for (let i = 0; i < images; i += 1) {
		const bytes = new Uint8Array(imageSize);
		for (let b = 0; b < bytes.length; b += 1) bytes[b] = (b + i) % 256;

		const key = `tenants/${tenantId}/gallery/photo-${i}.jpg`;
		imageKeys.push(key);
		imageBytes.set(key, bytes);

		await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: "image/jpeg" } });

		await env.DB.prepare(
			`INSERT INTO gallery_images
         (id, tenant_id, r2_key, parsed_slug, custom_title, alt_text, file_size, cdn_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				crypto.randomUUID(),
				tenantId,
				key,
				`photo-${i}`,
				null,
				`Photo ${i}`,
				bytes.byteLength,
				`https://cdn.grove.place/${key}`,
				now,
			)
			.run();
	}

	return {
		tenantId,
		subdomain,
		postCount: posts,
		pageCount: pages,
		imageCount: images,
		imageKeys,
		imageBytes,
	};
}

export interface StartResult {
	status: number;
	body: { exportId?: string; error?: string; code?: string; exportIdInProgress?: string };
}

/** Ask the worker to start an export, exactly as aspen does over the binding. */
export async function startExport(
	site: SeededSite,
	options: { includeImages?: boolean; deliveryMethod?: "email" | "download"; mode?: string } = {},
): Promise<StartResult> {
	const response = await exports.default.fetch("https://export/exports", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			tenantId: site.tenantId,
			userEmail: `owner@${site.subdomain}.example.com`,
			username: site.subdomain,
			mode: options.mode ?? "blog",
			includeImages: options.includeImages ?? true,
			deliveryMethod: options.deliveryMethod ?? "download",
		}),
	});

	return { status: response.status, body: (await response.json()) as StartResult["body"] };
}

export async function readExport(id: string): Promise<Record<string, unknown>> {
	const response = await exports.default.fetch(`https://export/exports/${id}`);
	return (await response.json()) as Record<string, unknown>;
}

/** The archive, unzipped. Fails loudly rather than returning a half-read map. */
export async function downloadArchive(r2Key: string): Promise<Record<string, Uint8Array>> {
	const object = await env.EXPORTS_BUCKET.get(r2Key);
	if (!object) throw new Error(`No archive at ${r2Key}`);
	const bytes = new Uint8Array(await object.arrayBuffer());
	return unzipSync(bytes);
}
