/**
 * Cancel Export Job
 *
 * POST /api/export/[id]/cancel
 *
 * A proxy to `grove-export`, which terminates the workflow, aborts any partial
 * multipart upload, and marks the row `cancelled`.
 *
 * This route used to do the last of those three and none of the first two: it
 * wrote `status = 'failed'` (with the note "Cancelled by user") while the job
 * carried on writing a zip nobody would ever see. That is where the historic
 * `Cancelled by user` rows came from — a D1 update pretending to be a cancel.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { getVerifiedTenantId } from "@autumnsgrove/lattice/auth/session";
import { API_ERRORS, throwGroveError, buildErrorJson } from "@autumnsgrove/lattice/errors";
import { validateUUID } from "@autumnsgrove/lattice/utils/validation";
import { readWorkerJson } from "#lib/server/export-worker.js";
import { env as cloudflareEnv } from "cloudflare:workers";

const ACTIVE_PHASES = ["pending", "querying", "assembling", "uploading", "notifying"];

export const POST: RequestHandler = async ({ params, platform, locals }) => {
	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	if (!cloudflareEnv.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	if (!validateUUID(params.id)) {
		throwGroveError(400, API_ERRORS.VALIDATION_FAILED, "API", {
			detail: "Invalid export ID format",
		});
	}

	const tenantId = await getVerifiedTenantId(cloudflareEnv.DB, locals.tenantId, locals.user);

	const record = await cloudflareEnv.DB.prepare(
		`SELECT status FROM storage_exports WHERE id = ? AND tenant_id = ?`,
	)
		.bind(params.id, tenantId)
		.first<{ status: string }>();

	if (!record) {
		return json(buildErrorJson(API_ERRORS.EXPORT_NOT_FOUND), { status: 404 });
	}

	if (!ACTIVE_PHASES.includes(record.status)) {
		return json(
			{ success: false, message: `This export is already ${record.status}.` },
			{ status: 409 },
		);
	}

	if (!cloudflareEnv.EXPORT) {
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", {
			detail: "Export service not available",
		});
	}

	const response = await cloudflareEnv.EXPORT.fetch(`https://export/exports/${params.id}/cancel`, {
		method: "POST",
	});

	const body = await readWorkerJson<{ success?: boolean; message?: string }>(response);

	if (!response.ok) {
		// A body we can't read is not a refusal we can repeat; treat it as the
		// worker being unavailable.
		if (!body) {
			throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", {
				detail: `Export worker returned ${response.status}`,
			});
		}
		return json(body, { status: response.status });
	}

	return json({ success: true, status: "cancelled" });
};
