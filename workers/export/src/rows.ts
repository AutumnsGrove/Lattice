/**
 * Export V4 — the `storage_exports` row
 *
 * Every read and write of an export's state goes through this file, so the row
 * has exactly one shape in the codebase and the page, the cron, and the workflow
 * cannot disagree about what a status means.
 *
 * Prepared statements, not Drizzle: this worker's job is five columns of one
 * table, and pulling the engine schema package into a `WorkflowEntrypoint` buys
 * nothing. `ExportRow` in ./types.ts is the contract instead.
 */

import type { ExportParams, ExportRow, ItemKind, ExportStatus } from "./types";
import { EXPIRY_DAYS } from "./limits";

/** Raised when the partial unique index rejects a second active export. */
export class ActiveExportExists extends Error {
	constructor() {
		super("An export is already in progress for this tenant");
		this.name = "ActiveExportExists";
	}
}

/**
 * The active-status list as SQL. Kept beside the code that uses it so a status
 * rename cannot leave one write unguarded.
 */
const ACTIVE_STATUS_SQL = "('pending','querying','assembling','uploading','notifying')";

export function nowSeconds(): number {
	return Math.floor(Date.now() / 1000);
}

/**
 * Insert the row that the whole job reports into.
 *
 * The database, not a prior SELECT, decides whether a second active export is
 * allowed — the partial unique index from migration 129 turns a race into an
 * error instead of two concurrent jobs writing the same R2 key.
 */
export async function createExport(
	db: D1Database,
	params: ExportParams,
	now = nowSeconds(),
): Promise<void> {
	try {
		await db
			.prepare(
				`INSERT INTO storage_exports
           (id, tenant_id, user_email, include_images, delivery_method, status, progress,
            items_done, mode, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, ?, ?, ?, ?)`,
			)
			.bind(
				params.exportId,
				params.tenantId,
				params.userEmail,
				params.includeImages ? 1 : 0,
				params.deliveryMethod,
				params.mode,
				now,
				now,
				now + EXPIRY_DAYS * 24 * 60 * 60,
			)
			.run();
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (/UNIQUE constraint failed/i.test(message)) throw new ActiveExportExists();
		throw err;
	}
}

export async function getExport(db: D1Database, id: string): Promise<ExportRow | null> {
	return await db.prepare(`SELECT * FROM storage_exports WHERE id = ?`).bind(id).first<ExportRow>();
}

export async function getExportForTenant(
	db: D1Database,
	id: string,
	tenantId: string,
): Promise<ExportRow | null> {
	return await db
		.prepare(`SELECT * FROM storage_exports WHERE id = ? AND tenant_id = ?`)
		.bind(id, tenantId)
		.first<ExportRow>();
}

/**
 * Report progress. Called from inside `assemble` on a timer, so it is written to
 * be cheap and to never throw into the archive loop — a progress bar must not be
 * able to kill an export.
 */
export async function reportProgress(
	db: D1Database,
	id: string,
	patch: { status?: ExportStatus; progress?: number; itemsDone?: number; itemsKind?: ItemKind },
): Promise<void> {
	const sets: string[] = ["updated_at = ?"];
	const binds: unknown[] = [nowSeconds()];

	if (patch.status !== undefined) {
		sets.push("status = ?");
		binds.push(patch.status);
	}
	if (patch.progress !== undefined) {
		sets.push("progress = ?");
		binds.push(Math.max(0, Math.min(100, Math.round(patch.progress))));
	}
	if (patch.itemsDone !== undefined) {
		sets.push("items_done = ?");
		binds.push(patch.itemsDone);
	}
	if (patch.itemsKind !== undefined) {
		sets.push("items_kind = ?");
		binds.push(patch.itemsKind);
	}

	binds.push(id);

	try {
		// Only a live row may be moved. A step that finishes after a cancel would
		// otherwise flip `cancelled` back to `assembling`, and the page would show a
		// job nobody can stop or download.
		await db
			.prepare(
				`UPDATE storage_exports SET ${sets.join(", ")} WHERE id = ? AND status IN ${ACTIVE_STATUS_SQL}`,
			)
			.bind(...binds)
			.run();
	} catch {
		// Best effort by design: the archive is the product, the bar is a courtesy.
	}
}

/**
 * Record the live multipart upload so cancel and rollback can abort it.
 *
 * The key is written here, not only at completion: an in-flight export has no
 * `r2_key` yet, and an abort that has to guess the object name aborts nothing.
 */
export async function recordUpload(
	db: D1Database,
	id: string,
	uploadId: string,
	r2Key: string,
	status: ExportStatus,
): Promise<void> {
	await db
		.prepare(
			`UPDATE storage_exports SET upload_id = ?, r2_key = ?, status = ?, updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_STATUS_SQL}`,
		)
		.bind(uploadId, r2Key, status, nowSeconds(), id)
		.run();
}

export async function clearUpload(db: D1Database, id: string): Promise<void> {
	await db
		.prepare(`UPDATE storage_exports SET upload_id = NULL, updated_at = ? WHERE id = ?`)
		.bind(nowSeconds(), id)
		.run();
}

/** The one write that makes an export real: a key, a size, and counts that match. */
export async function completeExport(
	db: D1Database,
	id: string,
	result: {
		r2Key: string;
		bytes: number;
		itemCounts: { posts: number; pages: number; images: number };
		skipped: string[];
	},
): Promise<boolean> {
	const now = nowSeconds();
	const written = await db
		.prepare(
			`UPDATE storage_exports
         SET status = 'complete', progress = 100, r2_key = ?, file_size_bytes = ?,
             item_counts = ?, items_done = ?, skipped_images = ?, upload_id = NULL,
             completed_at = ?, updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_STATUS_SQL}`,
		)
		.bind(
			result.r2Key,
			result.bytes,
			JSON.stringify(result.itemCounts),
			result.itemCounts.posts + result.itemCounts.pages + result.itemCounts.images,
			result.skipped.length > 0 ? JSON.stringify(result.skipped) : null,
			now,
			now,
			id,
		)
		.run();

	// False means a cancel got there first: the row is `cancelled` and the
	// archive belongs in the bin, not in the bucket.
	return ((written.meta as D1Meta).changes ?? 0) > 0;
}

/**
 * Record what became of the ready email.
 *
 * Separate from `error_message` on purpose: that column means the export broke,
 * and a mail server saying no leaves an archive that is entirely fine (#1883).
 * Best effort like `reportProgress` — the row is bookkeeping, and a failed write
 * here must never be the reason a finished export is reported as broken.
 *
 * `sentAt` and `error` are mutually exclusive by construction; passing neither
 * would say nothing, so it is not an accepted shape.
 */
export async function recordNotification(
	db: D1Database,
	id: string,
	outcome: { sentAt: number } | { error: string },
): Promise<void> {
	const sentAt = "sentAt" in outcome ? outcome.sentAt : null;
	const error = "error" in outcome ? outcome.error.slice(0, 500) : null;

	try {
		await db
			.prepare(
				`UPDATE storage_exports SET notified_at = ?, notification_error = ?, updated_at = ?
         WHERE id = ?`,
			)
			.bind(sentAt, error, nowSeconds(), id)
			.run();
	} catch {
		// Nothing to do about it here, and nothing worth failing an export over.
	}
}

/** Fail with the real reason. "Please try again" is not a diagnosis. */
export async function failExport(
	db: D1Database,
	id: string,
	message: string,
	skipped?: string[],
): Promise<void> {
	await db
		.prepare(
			`UPDATE storage_exports
         SET status = 'failed', error_message = ?, upload_id = NULL,
             skipped_images = COALESCE(?, skipped_images), updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_STATUS_SQL}`,
		)
		.bind(
			message.slice(0, 500),
			skipped && skipped.length ? JSON.stringify(skipped) : null,
			nowSeconds(),
			id,
		)
		.run();
}

/**
 * Cancel, guarded like every other move.
 *
 * The route checks the row first, but between that check and this write the
 * workflow can finish — and overwriting `complete` with `cancelled` would leave
 * a zip in R2 that no row points at. Returns false when it lost that race, so
 * the caller can say what actually happened.
 */
export async function cancelExport(db: D1Database, id: string): Promise<boolean> {
	const written = await db
		.prepare(
			`UPDATE storage_exports
         SET status = 'cancelled', error_message = NULL, upload_id = NULL, updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_STATUS_SQL}`,
		)
		.bind(nowSeconds(), id)
		.run();

	return ((written.meta as D1Meta).changes ?? 0) > 0;
}
