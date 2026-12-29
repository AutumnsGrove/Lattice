/**
 * Garden Shed API: POST /api/grafts/upgrades/tend
 *
 * Open the garden shed for self-service billing management.
 * Redirects to BillingHub portal — all Stripe logic lives in billing-api.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import type { TendRequest, TendResponse } from "../../types";
import { createUpgradeConfig } from "../../config";
import { throwGroveError, API_ERRORS } from "#lib/errors/index.js";
import { getVerifiedTenantId } from "#lib/auth/session.js";
import { createThreshold } from "#lib/platform/threshold/factory.js";
import { thresholdCheck } from "#lib/platform/threshold/adapters/sveltekit.js";
import { buildPortalUrl } from "#lib/platform/config/billing.js";
import { logBillingAudit } from "#lib/server/billing.js";
import { env as cloudflareEnv } from "cloudflare:workers";

const TEND_RATE_LIMIT = { limit: 20, windowSeconds: 3600 }; // 20 per hour

export const POST: RequestHandler = async ({ request, platform, locals }): Promise<Response> => {
	// Authentication required
	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	// CSRF validation — use URL.origin for exact domain match (prevents grove.place.evil.com bypass)
	const requestOrigin = request.headers.get("origin") || request.headers.get("referer");
	try {
		if (!requestOrigin) throw new Error("Missing origin");
		const originUrl = new URL(requestOrigin);
		const expectedUrl = new URL(locals.origin ?? "https://grove.place");
		if (originUrl.origin !== expectedUrl.origin) {
			throwGroveError(403, API_ERRORS.INVALID_ORIGIN, "API");
		}
	} catch (e) {
		if ((e as { status?: number }).status === 403) throw e;
		throwGroveError(403, API_ERRORS.INVALID_ORIGIN, "API");
	}

	// Environment check
	if (!cloudflareEnv.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	// Get and verify tenant
	const tenantId = locals.tenantId;
	if (!tenantId) {
		throwGroveError(400, API_ERRORS.TENANT_CONTEXT_REQUIRED, "API");
	}

	const verifiedTenantId = await getVerifiedTenantId(cloudflareEnv.DB, tenantId, locals.user);

	// Rate limiting
	const threshold = createThreshold(cloudflareEnv);
	if (threshold) {
		const denied = await thresholdCheck(threshold, {
			key: `tend:${verifiedTenantId}`,
			limit: TEND_RATE_LIMIT.limit,
			windowSeconds: TEND_RATE_LIMIT.windowSeconds,
		});

		if (denied) {
			return denied;
		}
	}

	// Parse request body
	let body: TendRequest;
	try {
		body = await request.json();
	} catch {
		throwGroveError(400, API_ERRORS.INVALID_REQUEST_BODY, "API");
	}

	const { returnTo } = body;

	// Build BillingHub portal URL — all Stripe logic lives in billing-api
	const config = createUpgradeConfig(cloudflareEnv as unknown as Record<string, string | undefined>);

	const redirectUrl = returnTo?.startsWith("/")
		? `${config.appUrl}${returnTo}`
		: `${config.appUrl}/garden`;

	const shedUrl = buildPortalUrl(redirectUrl);

	// Audit log the portal access
	await logBillingAudit(cloudflareEnv.DB, {
		tenantId: verifiedTenantId,
		action: "garden_shed_opened",
		details: { returnTo },
		userEmail: locals.user.email,
	});

	const response: TendResponse = {
		shedUrl,
	};

	return json(response);
};
