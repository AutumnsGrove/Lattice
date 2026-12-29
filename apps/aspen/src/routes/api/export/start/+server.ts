/**
 * Start Zip Export Job
 *
 * POST /api/export/start
 *
 * Initiates a background zip export job for the authenticated user.
 * Returns a jobId and initial status. The Durable Object handles
 * the actual work of querying, assembling, and uploading the zip.
 *
 * Requests payload:
 * - includeImages?: boolean (default: true)
 * - deliveryMethod?: 'email' | 'download' (default: 'email')
 *
 * Response:
 * - exportId: string
 * - status: 'pending'
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { getVerifiedTenantId } from "@autumnsgrove/lattice/auth/session";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold/factory";
import {
	thresholdCheckWithResult,
	thresholdHeaders,
} from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { getEndpointLimitByKey } from "@autumnsgrove/lattice/platform/threshold/config";
import { readWorkerJson } from "#lib/server/export-worker.js";
import { API_ERRORS, throwGroveError, logGroveError } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

interface StartExportRequest {
	includeImages?: boolean;
	deliveryMethod?: "email" | "download";
}

export const POST: RequestHandler = async ({ request, platform, locals }) => {
	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	if (!cloudflareEnv.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	try {
		// Parse request body
		let body: StartExportRequest = {};
		try {
			body = (await request.json()) as StartExportRequest;
		} catch {
			throwGroveError(400, API_ERRORS.INVALID_REQUEST_BODY, "API");
		}

		const includeImages = body.includeImages !== false; // default true
		const deliveryMethod = body.deliveryMethod || "email";

		// Validate deliveryMethod
		if (!["email", "download"].includes(deliveryMethod)) {
			throwGroveError(400, API_ERRORS.VALIDATION_FAILED, "API", {
				detail: "deliveryMethod must be 'email' or 'download'",
			});
		}

		// Get verified tenant
		const tenantId = await getVerifiedTenantId(cloudflareEnv.DB, locals.tenantId, locals.user);

		// Check rate limit BEFORE checking for in-progress exports
		// This prevents spamming the check itself
		const RATE_LIMIT = getEndpointLimitByKey("export/zip-start");
		let rateLimitResult = {
			allowed: true,
			remaining: RATE_LIMIT.limit,
			resetAt: 0,
		};

		const threshold = createThreshold(cloudflareEnv, {
			identifier: locals.user?.id,
		});
		if (threshold) {
			const { result, response } = await thresholdCheckWithResult(threshold, {
				key: `export-zip:${tenantId}`,
				limit: RATE_LIMIT.limit,
				windowSeconds: RATE_LIMIT.windowSeconds,
			});
			if (response) return response;
			rateLimitResult = result;
		}

		// Get tenant info for the export worker
		const tenant = await cloudflareEnv.DB.prepare("SELECT subdomain FROM tenants WHERE id = ?")
			.bind(tenantId)
			.first<{ subdomain: string }>();

		if (!tenant) {
			throwGroveError(404, API_ERRORS.RESOURCE_NOT_FOUND, "API");
		}

		if (!cloudflareEnv.EXPORT) {
			throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", {
				detail: "Export service not available",
			});
		}

		// The worker owns the row and the workflow. aspen's job is to have verified
		// who is asking and which tenant they may export — never to write the record.
		const startResponse = await cloudflareEnv.EXPORT.fetch("https://export/exports", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				tenantId,
				userEmail: locals.user.email,
				username: tenant.subdomain,
				includeImages,
				deliveryMethod,
			}),
		});

		const started =
			(await readWorkerJson<{
				exportId?: string;
				status?: string;
				error?: string;
				code?: string;
			}>(startResponse)) ?? {};

		if (!startResponse.ok) {
			// A non-JSON failure means the worker itself could not answer. Say so
			// rather than echoing an empty object back as though it were a refusal.
			if (!started.error) {
				throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", {
					detail: `Export worker returned ${startResponse.status}`,
				});
			}

			// 409 means an export is already running, 400 means the request is wrong —
			// both are the worker's sentences to say, not ours to invent.
			return json(started, {
				status: startResponse.status,
				headers: thresholdHeaders(rateLimitResult, RATE_LIMIT.limit),
			});
		}

		// Audit log
		try {
			await cloudflareEnv.DB.prepare(
				`INSERT INTO audit_log (id, tenant_id, category, action, details, user_email, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
				.bind(
					crypto.randomUUID(),
					tenantId,
					"data_export",
					"zip_export_started",
					JSON.stringify({ exportId: started.exportId, includeImages, deliveryMethod }),
					locals.user.email,
					Math.floor(Date.now() / 1000),
				)
				.run();
		} catch (e) {
			// Don't fail export if audit logging fails
			logGroveError("API", API_ERRORS.OPERATION_FAILED, {
				detail: "Audit log write failed",
				cause: e,
			});
		}

		return json(
			{ exportId: started.exportId, status: "pending" },
			{
				status: 201,
				headers: thresholdHeaders(rateLimitResult, RATE_LIMIT.limit),
			},
		);
	} catch (err) {
		if ((err as { status?: number }).status) throw err;
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", { cause: err });
	}
};
