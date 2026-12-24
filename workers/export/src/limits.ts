/**
 * Export V4 — the numbers
 *
 * One home for every constant the job depends on. They are not spread through
 * the workflow because each one is a limit someone will want to look up while
 * reading a failed export, and because R2's part-size rules are not obvious.
 */

/**
 * R2 multipart parts must be at least 5 MiB and all equal except the last.
 * 8 MiB keeps the part count low (4 GiB → 512 parts) and stays clear of the
 * minimum without a tail buffer that could land one byte under it.
 */
export const PART_SIZE_BYTES = 8 * 1024 * 1024;

/** How much of a file we hold while pushing it into the zip stream. */
export const READ_CHUNK_BYTES = 1024 * 1024;

/**
 * fflate has no ZIP64, so an archive over 4 GiB is not representable. The
 * pre-flight refuses at 3.5 GiB — failing before the first byte is cheaper and
 * kinder than failing at the ceiling.
 */
export const MAX_PROJECTED_BYTES = 3.5 * 1024 * 1024 * 1024;

/**
 * One `assemble` step reads every file, and paid Workers allow 10,000
 * subrequests. Leave headroom for parts. Exceeding this is a loud refusal, not
 * a silent partial archive.
 */
export const MAX_FILES = 9_000;

/** Exports live for a week; `webhook-cleanup` deletes them from R2 after that. */
export const EXPIRY_DAYS = 7;

/** How often `assemble` writes progress to D1. Cheap enough to be frequent. */
export const PROGRESS_EVERY_ITEMS = 20;

/**
 * A row with an active status and no movement for this long is reported as
 * `stalled`. It is a *report*, not a verdict — the old 15-minute "Export timed
 * out" write is what made a working export look broken.
 */
export const STALLED_AFTER_SECONDS = 5 * 60;

/** Statuses that mean "a job is in flight", matching the partial unique index. */
export const ACTIVE_STATUSES = [
	"pending",
	"querying",
	"assembling",
	"uploading",
	"notifying",
] as const;

/** A rough per-post body size, so the pre-flight can estimate without reading. */
export const ESTIMATED_BYTES_PER_POST = 4 * 1024;
export const ESTIMATED_BYTES_PER_PAGE = 2 * 1024;

/** Archive layout. Names decided once, so the README and the writer agree. */
export const ARCHIVE_PATHS = {
	readme: "README.md",
	manifest: "manifest.json",
	contentIndex: "content-index.json",
	posts: "posts",
	pages: "pages",
	images: "images",
} as const;
