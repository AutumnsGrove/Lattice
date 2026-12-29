/**
 * Check Export Status
 *
 * GET /api/export/[id]/status
 *
 * A proxy to `grove-export`, which owns the row and can see the workflow's own
 * state. aspen's job here is only the gate: a real session, a real tenant, and
 * an export id that belongs to this site.
 *
 * What used to live here and does not any more: a 15-minute timer that wrote
 * `failed` over a job that was still running. Every one of the six historic
 * `storage_exports` rows is a variant of that lie — "Export timed out" written by
 * a poller that could not actually see the work. `stalled` now reports the same
 * suspicion without overwriting the truth.
 *
 * Response keeps its old field names so the page didn't have to change:
 *   id, status, progress, error, fileSize, itemCounts
 * and adds what the page can now use:
 *   itemsDone, itemsKind, stalled, skipped
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { getVerifiedTenantId } from "@autumnsgrove/lattice/auth/session";
import { API_ERRORS, throwGroveError, buildErrorJson } from "@autumnsgrove/lattice/errors";
import { validateUUID } from "@autumnsgrove/lattice/utils/validation";
import { readWorkerJson } from "#lib/server/export-worker.js";
import { env as cloudflareEnv } from "cloudflare:workers";

interface WorkerStatus {
	exportId: string;
	status: string;
	progress: number;
	itemsDone: number;
	itemsKind: string | null;
	itemCounts: { posts: number; pages: number; images: number } | null;
	skipped: string[];
	errorMessage: string | null;
	notifiedAt: number | null;
	notificationError: string | null;
	fileSizeBytes: number | null;
	expiresAt: number | null;
	stalled: boolean;
}

export const GET: RequestHandler = async ({ params, platform, locals }) => {
	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	if (!cloudflareEnv.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	try {
		if (!validateUUID(params.id)) {
			throwGroveError(400, API_ERRORS.VALIDATION_FAILED, "API", {
				detail: "Invalid export ID format",
			});
		}

		const tenantId = await getVerifiedTenantId(cloudflareEnv.DB, locals.tenantId, locals.user);

		// Tenant check first, in the database aspen trusts: the worker never needs
		// to be asked about a row that isn't this site's.
		const owned = await cloudflareEnv.DB.prepare(
			`SELECT id, created_at, updated_at, completed_at, expires_at
         FROM storage_exports WHERE id = ? AND tenant_id = ?`,
		)
			.bind(params.id, tenantId)
			.first<{
				id: string;
				created_at: number;
				updated_at: number | null;
				completed_at: number | null;
				expires_at: number | null;
			}>();

		if (!owned) {
			return json(buildErrorJson(API_ERRORS.EXPORT_NOT_FOUND), { status: 404 });
		}

		if (!cloudflareEnv.EXPORT) {
			throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", {
				detail: "Export service not available",
			});
		}

		const response = await cloudflareEnv.EXPORT.fetch(`https://export/exports/${params.id}`);

		// Only a 404 from the worker means "not found". A 500 — or an HTML platform
		// error — is the worker failing to answer, and telling the Wanderer their
		// export does not exist would be a lie with a stack trace behind it.
		if (response.status === 404) {
			return json(buildErrorJson(API_ERRORS.EXPORT_NOT_FOUND), { status: 404 });
		}

		const status = await readWorkerJson<WorkerStatus>(response);
		if (!response.ok || !status) {
			throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", {
				detail: `Export worker returned ${response.status}`,
			});
		}
		const now = Math.floor(Date.now() / 1000);
		const expired = status.status === "complete" && !!owned.expires_at && owned.expires_at < now;

		return json({
			id: status.exportId,
			status: expired ? "expired" : status.status,
			progress: status.progress,
			itemsDone: status.itemsDone,
			itemsKind: status.itemsKind,
			itemCounts: status.itemCounts,
			skipped: status.skipped,
			stalled: status.stalled,
			error: status.errorMessage,
			notifiedAt: status.notifiedAt,
			notificationError: status.notificationError,
			fileSize: status.fileSizeBytes,
			createdAt: owned.created_at,
			updatedAt: owned.updated_at,
			completedAt: owned.completed_at,
			expiresAt: owned.expires_at,
		});
	} catch (err) {
		if ((err as { status?: number }).status) throw err;
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", { cause: err });
	}
};
