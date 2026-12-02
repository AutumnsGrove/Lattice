/**
 * Export V4 — shared shapes
 *
 * The row in `storage_exports` is the truth the page reads. These types are its
 * shape, defined once, and imported by every part of the worker — the HTTP
 * layer, the workflow, and the archive builder.
 *
 * Why not Drizzle: the engine's `storageExports` table definition has never
 * learned about `updated_at` (migration 056) and would need this worker to bring
 * a schema package into a `WorkflowEntrypoint`. The workflow writes five columns
 * with prepared statements; the type below is what keeps them honest.
 */

/** The three things a finished zip can contain. `items_kind` is one of these. */
export type ItemKind = "posts" | "pages" | "images";

/** Phases, in order. Mirrors the values in `storage_exports.status`. */
export type ExportStatus =
	| "pending"
	| "querying"
	| "assembling"
	| "uploading"
	| "notifying"
	| "complete"
	| "failed"
	| "cancelled"
	| "expired";

/** Everything the workflow needs. Constructed by the HTTP layer, never by a client. */
export interface ExportParams {
	exportId: string;
	tenantId: string;
	userEmail: string;
	/** Subdomain, used for the filename and the download link. */
	username: string;
	/** Only `blog` is accepted until Amber ships (spec appendix). */
	mode: "blog";
	includeImages: boolean;
	deliveryMethod: "email" | "download";
}

/** The catalog: ids and keys only. Bodies are fetched while assembling. */
export interface Catalog {
	tenantId: string;
	posts: CatalogEntry[];
	pages: PageEntry[];
	media: MediaEntry[];
	totals: {
		posts: number;
		pages: number;
		images: number;
		/** Sum of media sizes. Texts are estimated; see `estimateTextBytes`. */
		bytes: number;
	};
}

/** A post, with exactly the metadata the content index needs — never its body. */
export interface CatalogEntry {
	id: string;
	slug: string;
	title: string;
	tags: string | null;
	status: string;
	/**
	 * Unix seconds, usually. A handful of rows were written as ISO strings by
	 * callers that reached for `toISOString()`; see `timestampToIso` (#1880).
	 */
	publishedAt: number | string | null;
}

export interface PageEntry {
	id: string;
	slug: string;
	title: string;
	type: string;
}

export interface MediaEntry {
	id: string;
	r2Key: string;
	filename: string;
	size: number | null;
	/** So a post's `featured_image` URL can be pointed at the archived copy. */
	cdnUrl: string | null;
}

/** What `assemble` produced, handed to `finalize`. */
export interface ArchiveResult {
	r2Key: string;
	uploadId: string;
	bytes: number;
	parts: { partNumber: number; etag: string }[];
	itemCounts: { posts: number; pages: number; images: number };
	/** Files that were catalogued but missing from R2, by archive path. */
	skipped: string[];
}

export interface ExportRow {
	id: string;
	tenant_id: string;
	user_email: string;
	include_images: number;
	delivery_method: "email" | "download";
	status: ExportStatus;
	progress: number;
	items_done: number;
	items_kind: ItemKind | null;
	mode: string;
	r2_key: string | null;
	file_size_bytes: number | null;
	item_counts: string | null;
	skipped_images: string | null;
	upload_id: string | null;
	error_message: string | null;
	/** Unix seconds Zephyr accepted the ready email. NULL means none was sent. */
	notified_at: number | null;
	/** Why the ready email did not go out. The archive is fine either way. */
	notification_error: string | null;
	created_at: number;
	updated_at: number | null;
	completed_at: number | null;
	expires_at: number | null;
}

/** The bindings this worker is allowed to have. Nothing else. */
export interface Env {
	DB: D1Database;
	IMAGES: R2Bucket;
	EXPORTS_BUCKET: R2Bucket;
	EXPORT_WORKFLOW: Workflow<ExportParams>;
	ZEPHYR?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
	ZEPHYR_URL?: string;
	ZEPHYR_API_KEY?: string;
}
