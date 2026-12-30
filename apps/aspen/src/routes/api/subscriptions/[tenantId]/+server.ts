/**
 * Subscriptions API — Email notification subscriptions
 *
 * POST   /api/subscriptions/[tenantId] — Subscribe to email notifications
 * DELETE /api/subscriptions/[tenantId] — Unsubscribe
 * GET    /api/subscriptions/[tenantId] — Check subscription status
 *
 * User-scoped: uses locals.user.id directly. No grove required.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { API_ERRORS, throwGroveError, logGroveError } from "@autumnsgrove/lattice/errors";
import {
	getSubscriptionTarget,
	subscribe,
	unsubscribe,
	isSubscribed,
} from "@autumnsgrove/lattice/server/services/subscriptions";
import { emailsMatch } from "@autumnsgrove/lattice/utils/user";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold";
import { thresholdCheck } from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { env as cloudflareEnv } from "cloudflare:workers";

/**
 * Refuse the two subscriptions that cannot work, before writing a row.
 *
 * `locals.tenantId` is the grove being *served* — it comes from the subdomain in
 * the URL — not the reader's home grove, so comparing against it rejected every
 * subscribe as "your own grove" (#1859). Ownership is the tenant row's `email`,
 * the same check Arbor uses to decide who may administer a grove.
 *
 * The tenant lookup doubles as validation: IDs are UUIDs for groves created
 * through onboarding and slugs for older ones, so existence is a question for
 * the table, not a format regex.
 */
async function assertCanSubscribe(
	db: D1Database,
	tenantId: string,
	readerEmail: string | null | undefined,
): Promise<void> {
	const target = await getSubscriptionTarget(db, tenantId);

	if (!target) {
		throwGroveError(404, API_ERRORS.RESOURCE_NOT_FOUND, "API", {
			detail: "Subscription target tenant not found",
		});
	}

	if (emailsMatch(target.ownerEmail, readerEmail)) {
		throwGroveError(400, API_ERRORS.INVALID_REQUEST_BODY, "API", {
			detail: "Cannot subscribe to your own grove",
		});
	}
}

export const POST: RequestHandler = async ({ params, request, platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const tenantId = params.tenantId;
	if (!tenantId) throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "API");

	const db = cloudflareEnv.DB;
	if (!db) throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");

	await assertCanSubscribe(db, tenantId, locals.user.email);

	// Rate limit: 30 subscription actions per hour
	const threshold = createThreshold(cloudflareEnv, { identifier: locals.user.id });
	if (threshold) {
		const denied = await thresholdCheck(threshold, {
			key: "subscriptions/toggle",
			limit: 30,
			windowSeconds: 3600,
			failMode: "open",
		});
		if (denied) return denied;
	}

	try {
		const body = await request.json().catch(() => ({}));
		const timezone =
			(body as Record<string, string>).timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

		const result = await subscribe(db, locals.user.id, locals.user.email, tenantId, timezone);
		return json({ success: true, subscribed: true, created: result.created });
	} catch (error) {
		if (error && typeof error === "object" && "status" in error) throw error;
		logGroveError("API", API_ERRORS.OPERATION_FAILED, {
			detail: "Subscription create failed",
			cause: error,
		});
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API");
	}
};

export const DELETE: RequestHandler = async ({ params, platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const tenantId = params.tenantId;
	if (!tenantId) throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "API");

	const db = cloudflareEnv.DB;
	if (!db) throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");

	// Rate limit
	const threshold = createThreshold(cloudflareEnv, { identifier: locals.user.id });
	if (threshold) {
		const denied = await thresholdCheck(threshold, {
			key: "subscriptions/toggle",
			limit: 30,
			windowSeconds: 3600,
			failMode: "open",
		});
		if (denied) return denied;
	}

	try {
		const removed = await unsubscribe(db, locals.user.id, tenantId);
		return json({ success: true, subscribed: false, removed });
	} catch (error) {
		if (error && typeof error === "object" && "status" in error) throw error;
		logGroveError("API", API_ERRORS.OPERATION_FAILED, {
			detail: "Subscription delete failed",
			cause: error,
		});
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API");
	}
};

export const GET: RequestHandler = async ({ params, platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const tenantId = params.tenantId;
	if (!tenantId) throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "API");

	const db = cloudflareEnv.DB;
	if (!db) throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");

	try {
		const subscribed = await isSubscribed(db, locals.user.id, tenantId);
		return json({ subscribed });
	} catch (error) {
		if (error && typeof error === "object" && "status" in error) throw error;
		logGroveError("API", API_ERRORS.OPERATION_FAILED, {
			detail: "Subscription check failed",
			cause: error,
		});
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API");
	}
};
