import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { getVerifiedTenantId } from "@autumnsgrove/lattice/auth/session";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold/factory";
import {
	thresholdCheckWithResult,
	thresholdHeaders,
} from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { getEndpointLimitByKey } from "@autumnsgrove/lattice/platform/threshold/config";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

/**
 * Data Export API
 *
 * Allows users to export their data in various formats:
 * - full: All posts, pages, images, and settings
 * - posts: Blog posts in Markdown format
 * - media: Uploaded images and files
 *
 * Privacy Policy Section 5.2 guarantees:
 * "You can export your data (posts, pages, media) at any time in standard formats."
 *
 * Rate limiting: 10 exports per hour per tenant (configured in rate-limits/config.ts).
 */

export type ExportType = "full" | "posts" | "media" | "pages";

// Rate limit config is now centralized in @autumnsgrove/lattice/server/rate-limits/config.ts
const EXPORT_RATE_LIMIT = getEndpointLimitByKey("export/data");

interface PostRecord {
	id: string;
	slug: string;
	title: string;
	description: string | null;
	markdown_content: string;
	tags: string;
	status: string;
	featured_image: string | null;
	published_at: number | null;
	created_at: number;
	updated_at: number;
}

interface PageRecord {
	id: string;
	slug: string;
	title: string;
	description: string | null;
	markdown_content: string;
	type: string;
	created_at: number;
	updated_at: number;
}

interface MediaRecord {
	id: string;
	r2_key: string;
	parsed_slug: string | null;
	custom_title: string | null;
	alt_text: string | null;
	file_size: number | null;
	cdn_url: string | null;
	created_at: number;
}

/** Request body for POST /api/export */
interface ExportRequest {
	type: ExportType;
}

/**
 * POST /api/export
 *
 * Returns exported data as JSON (for now).
 * Future: Return as ZIP file with markdown files and media.
 *
 * Uses POST (not GET) because:
 * 1. Exports are non-idempotent (rate limiting consumes quota)
 * 2. Prevents accidental triggering via image tags, link prefetch, or browser history
 * 3. Enables CSRF protection to prevent malicious sites from triggering exports
 * 4. Audit logs should not be written from GET requests (side effects)
 */
export const POST: RequestHandler = async ({ request, platform, locals }) => {
	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	if (!cloudflareEnv.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	const body = (await request.json()) as ExportRequest;
	const exportType = body.type || "full";
	const validTypes = ["full", "posts", "media", "pages"];

	if (!validTypes.includes(exportType)) {
		throwGroveError(400, API_ERRORS.VALIDATION_FAILED, "API");
	}

	const requestedTenantId = locals.tenantId;

	try {
		const tenantId = await getVerifiedTenantId(cloudflareEnv.DB, requestedTenantId, locals.user);

		// Check export size BEFORE rate limit (don't consume quota for oversized exports)
		// Tenants with >5000 items should contact support for bulk exports
		const MAX_EXPORT_ITEMS = 5000;
		const needsPosts = exportType === "full" || exportType === "posts";
		const needsMedia = exportType === "full" || exportType === "media";
		const needsPages = exportType === "full" || exportType === "pages";

		// Parallelize count queries — each has individual error handling
		const [postCount, mediaCount, pageCount] = await Promise.all([
			needsPosts
				? cloudflareEnv.DB.prepare("SELECT COUNT(*) as count FROM posts WHERE tenant_id = ?")
						.bind(tenantId)
						.first<{ count: number }>()
						.catch((err) => {
							console.warn("[Export] Post count failed:", err);
							return null;
						})
				: Promise.resolve(null),
			needsMedia
				? cloudflareEnv.DB.prepare(
						"SELECT COUNT(*) as count FROM gallery_images WHERE tenant_id = ?",
					)
						.bind(tenantId)
						.first<{ count: number }>()
						.catch((err) => {
							console.warn("[Export] Media count failed:", err);
							return null;
						})
				: Promise.resolve(null),
			needsPages
				? cloudflareEnv.DB.prepare("SELECT COUNT(*) as count FROM pages WHERE tenant_id = ?")
						.bind(tenantId)
						.first<{ count: number }>()
						.catch((err) => {
							console.warn("[Export] Page count failed:", err);
							return null;
						})
				: Promise.resolve(null),
		]);

		if (postCount && postCount.count > MAX_EXPORT_ITEMS) {
			throwGroveError(413, API_ERRORS.EXPORT_TOO_LARGE, "API");
		}
		if (mediaCount && mediaCount.count > MAX_EXPORT_ITEMS) {
			throwGroveError(413, API_ERRORS.EXPORT_TOO_LARGE, "API");
		}
		if (pageCount && pageCount.count > MAX_EXPORT_ITEMS) {
			throwGroveError(413, API_ERRORS.EXPORT_TOO_LARGE, "API");
		}

		// Check rate limit after size validation (so oversized exports don't consume quota)
		// Uses Threshold SDK from @autumnsgrove/lattice/threshold
		const threshold = createThreshold(cloudflareEnv, {
			identifier: locals.user?.id,
		});
		let rateLimitResult = {
			allowed: true,
			remaining: EXPORT_RATE_LIMIT.limit,
			resetAt: 0,
		};

		if (threshold) {
			const { result, response } = await thresholdCheckWithResult(threshold, {
				key: `export:${tenantId}`,
				limit: EXPORT_RATE_LIMIT.limit,
				windowSeconds: EXPORT_RATE_LIMIT.windowSeconds,
			});
			rateLimitResult = result;
			if (response) {
				// Return the 429 response from the middleware
				return response;
			}
		} else {
			console.warn("[Export] KV not configured, rate limiting disabled");
		}

		const exportData: {
			exportedAt: string;
			type: ExportType;
			tenant: string;
			posts?: Array<{
				slug: string;
				title: string;
				description: string | null;
				content: string;
				tags: string[];
				status: string;
				featuredImage: string | null;
				publishedAt: string | null;
				createdAt: string;
				updatedAt: string;
			}>;
			pages?: Array<{
				slug: string;
				title: string;
				description: string | null;
				content: string;
				type: string;
				createdAt: string;
				updatedAt: string;
			}>;
			media?: Array<{
				r2Key: string;
				name: string | null;
				url: string | null;
				size: number | null;
				altText: string | null;
				createdAt: string;
			}>;
		} = {
			exportedAt: new Date().toISOString(),
			type: exportType,
			tenant: tenantId,
		};

		// Export posts
		if (exportType === "full" || exportType === "posts") {
			const posts = await cloudflareEnv.DB.prepare(
				`SELECT id, slug, title, description, markdown_content, tags, status,
                featured_image, published_at, created_at, updated_at
         FROM posts WHERE tenant_id = ?
         ORDER BY created_at DESC`,
			)
				.bind(tenantId)
				.all<PostRecord>();

			exportData.posts = (posts.results || []).map((post) => ({
				slug: post.slug,
				title: post.title,
				description: post.description,
				content: post.markdown_content,
				tags: JSON.parse(post.tags || "[]"),
				status: post.status,
				featuredImage: post.featured_image,
				publishedAt: post.published_at ? new Date(post.published_at * 1000).toISOString() : null,
				createdAt: new Date(post.created_at * 1000).toISOString(),
				updatedAt: new Date(post.updated_at * 1000).toISOString(),
			}));
		}

		// Export pages
		if (exportType === "full" || exportType === "pages") {
			const pages = await cloudflareEnv.DB.prepare(
				`SELECT id, slug, title, description, markdown_content, type, created_at, updated_at
         FROM pages WHERE tenant_id = ?
         ORDER BY nav_order ASC`,
			)
				.bind(tenantId)
				.all<PageRecord>();

			exportData.pages = (pages.results || []).map((page) => ({
				slug: page.slug,
				title: page.title,
				description: page.description,
				content: page.markdown_content,
				type: page.type,
				createdAt: new Date(page.created_at * 1000).toISOString(),
				updatedAt: new Date(page.updated_at * 1000).toISOString(),
			}));
		}

		// Export media (metadata only - actual files available via URLs)
		if (exportType === "full" || exportType === "media") {
			const media = await cloudflareEnv.DB.prepare(
				`SELECT id, r2_key, parsed_slug, custom_title, alt_text, file_size, cdn_url, created_at
         FROM gallery_images WHERE tenant_id = ?
         ORDER BY created_at DESC`,
			)
				.bind(tenantId)
				.all<MediaRecord>();

			exportData.media = (media.results || []).map((m) => ({
				r2Key: m.r2_key,
				name: m.custom_title || m.parsed_slug,
				url: m.cdn_url,
				size: m.file_size,
				altText: m.alt_text,
				createdAt: new Date(m.created_at * 1000).toISOString(),
			}));
		}

		// Audit log: data export
		try {
			await cloudflareEnv.DB.prepare(
				`INSERT INTO audit_log (id, tenant_id, category, action, details, user_email, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
				.bind(
					crypto.randomUUID(),
					tenantId,
					"data_export",
					"export_requested",
					JSON.stringify({
						type: exportType,
						postsCount: exportData.posts?.length ?? 0,
						pagesCount: exportData.pages?.length ?? 0,
						mediaCount: exportData.media?.length ?? 0,
					}),
					locals.user.email,
					Math.floor(Date.now() / 1000),
				)
				.run();
		} catch (e) {
			// Don't fail export if audit logging fails
			console.error("[Export Audit] Failed to log:", e);
		}

		// Return as JSON with download headers
		return new Response(JSON.stringify(exportData, null, 2), {
			status: 200,
			headers: {
				"Content-Type": "application/json",
				"Content-Disposition": `attachment; filename="grove-export-${exportType}-${new Date().toISOString().split("T")[0]}.json"`,
				"Cache-Control": "no-cache",
				...thresholdHeaders(rateLimitResult, EXPORT_RATE_LIMIT.limit),
			},
		});
	} catch (err) {
		if ((err as { status?: number }).status) throw err;
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", { cause: err });
	}
};
