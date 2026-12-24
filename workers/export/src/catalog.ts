/**
 * Export V4 — the catalog
 *
 * The first workflow step: ask D1 what exists, keep only ids and keys, and refuse
 * early if the answer is bigger than a zip can hold.
 *
 * Two decisions live here:
 *
 * 1. **Ids, not content.** A step's result is capped at 1 MiB and persisted as
 *    workflow state. Post bodies are read while assembling instead, which keeps
 *    the checkpoint small and means a post deleted mid-export simply disappears
 *    rather than shifting an index.
 * 2. **Refuse before the first byte.** fflate has no ZIP64, so a 4 GiB archive is
 *    not representable. Finding that out at 3.9 GiB costs the Wanderer a minute
 *    and the exporter the whole upload.
 */

import type { Catalog } from "./types";
import {
	ESTIMATED_BYTES_PER_PAGE,
	ESTIMATED_BYTES_PER_POST,
	MAX_FILES,
	MAX_PROJECTED_BYTES,
} from "./limits";

/** A catalog that cannot become a zip. The message is shown to the Wanderer. */
export class ExportTooLarge extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ExportTooLarge";
	}
}

interface PostRow {
	id: string;
	slug: string;
	title: string;
	tags: string | null;
	status: string;
	/** INTEGER unix seconds by contract; ISO text in a few rows (#1880). */
	published_at: number | string | null;
}

interface PageRow {
	id: string;
	slug: string;
	title: string;
	type: string;
}

interface GalleryRow {
	id: string;
	r2_key: string;
	parsed_slug: string | null;
	custom_title: string | null;
	file_size: number | null;
	cdn_url: string | null;
}

export async function buildCatalog(
	db: D1Database,
	options: { tenantId: string; includeImages: boolean },
): Promise<Catalog> {
	// Posts and pages: metadata only, never bodies. Ordered the way the zip should read.
	const postsResult = await db
		.prepare(
			`SELECT id, slug, title, tags, status, published_at
		 FROM posts WHERE tenant_id = ? ORDER BY created_at DESC`,
		)
		.bind(options.tenantId)
		.all<PostRow>();

	const pagesResult = await db
		.prepare(`SELECT id, slug, title, type FROM pages WHERE tenant_id = ? ORDER BY nav_order ASC`)
		.bind(options.tenantId)
		.all<PageRow>();

	const posts = postsResult.results ?? [];
	const pages = pagesResult.results ?? [];

	// `gallery_images` is the live image table; the legacy `media` table is unused
	// (its rows were migrated, and ExportDO read the same table for the same
	// reason — see #1360).
	let media: Catalog["media"] = [];
	if (options.includeImages) {
		const mediaResult = await db
			.prepare(
				`SELECT id, r2_key, parsed_slug, custom_title, file_size, cdn_url
         FROM gallery_images WHERE tenant_id = ? ORDER BY created_at DESC`,
			)
			.bind(options.tenantId)
			.all<GalleryRow>();

		media = (mediaResult.results ?? []).map((row) => ({
			id: row.id,
			r2Key: row.r2_key,
			filename: deriveMediaFilename(row),
			size: row.file_size,
			cdnUrl: row.cdn_url,
		}));
	}

	const declaredBytes = media.reduce((sum, m) => sum + (m.size ?? 0), 0);
	const bytes =
		declaredBytes +
		posts.length * ESTIMATED_BYTES_PER_POST +
		pages.length * ESTIMATED_BYTES_PER_PAGE;

	const catalog: Catalog = {
		tenantId: options.tenantId,
		posts: posts.map((p) => ({
			id: p.id,
			slug: p.slug,
			title: p.title,
			tags: p.tags,
			status: p.status,
			publishedAt: p.published_at,
		})),
		pages: pages.map((p) => ({ id: p.id, slug: p.slug, title: p.title, type: p.type })),
		media,
		totals: { posts: posts.length, pages: pages.length, images: media.length, bytes },
	};

	enforceCeilings(catalog);
	return catalog;
}

/**
 * The ceilings, stated in the Wanderer's language rather than in bytes. Both are
 * refusals, not truncations: an export that quietly leaves things out is the
 * failure this feature exists to end.
 */
/**
 * `assemble` asks the catalog for every id in turn, so the catalog must come
 * back as one serializable step result — capped at 1 MiB by Workflows. A site
 * large enough to hit that would have tens of thousands of posts.
 */
export function enforceCeilings(catalog: Catalog): void {
	const fileCount = catalog.totals.posts + catalog.totals.pages + catalog.totals.images;

	if (JSON.stringify(catalog).length > 512 * 1024) {
		throw new ExportTooLarge(
			"This site has too many posts and pages to list in one export. Contact support and we'll " +
				"pack it in parts for you.",
		);
	}

	if (catalog.totals.bytes > MAX_PROJECTED_BYTES) {
		throw new ExportTooLarge(
			`Your content is about ${formatGigabytes(catalog.totals.bytes)}, which is larger than a single ` +
				`export can hold (3.5 GB). Contact support and we'll pack it in parts for you.`,
		);
	}

	if (fileCount > MAX_FILES) {
		throw new ExportTooLarge(
			`Your site has ${fileCount.toLocaleString("en-US")} files to pack, which is more than one ` +
				`export can hold (${MAX_FILES.toLocaleString("en-US")}). Contact support and we'll split it.`,
		);
	}
}

/**
 * A filename a person would recognise in an archive: the custom title if they
 * gave one, otherwise the last segment of the R2 key (which is the filename they
 * uploaded). Sanitised because it ends up as a zip entry path.
 */
export function deriveMediaFilename(row: {
	r2_key: string;
	custom_title: string | null;
	id: string;
}): string {
	const r2Segment = row.r2_key.split("/").pop() || row.id;
	const extension = r2Segment.includes(".") ? `.${r2Segment.split(".").pop()}` : "";

	if (row.custom_title) {
		const safe = sanitizePathSegment(row.custom_title);
		return safe.length > 0 ? `${safe}${extension}` : r2Segment;
	}

	return sanitizePathSegment(r2Segment) || row.id;
}

/**
 * Zip entry names must not escape their directory. Allow letters, digits, dot,
 * dash, underscore — nothing that can become a separator or a traversal.
 */
export function sanitizePathSegment(value: string): string {
	return value
		.normalize("NFKD")
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.replace(/\.+$/, "");
}

function formatGigabytes(bytes: number): string {
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
