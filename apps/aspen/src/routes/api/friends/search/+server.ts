/**
 * Friends Search API — Find Groves
 *
 * GET — Search for groves by subdomain or display name
 *
 * Uses getUserHomeGrove only to exclude the user's own grove from results.
 * Grove-less users can still search — they just don't need self-exclusion.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { API_ERRORS, throwGroveError, logGroveError } from "@autumnsgrove/lattice/errors";
import { getUserHomeGrove } from "@autumnsgrove/lattice/server/services/users";
import { searchTenants } from "@autumnsgrove/lattice/server/services/friends";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold/factory";
import { thresholdCheck } from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { env as cloudflareEnv } from "cloudflare:workers";

export const GET: RequestHandler = async ({ url, platform, locals }) => {
	const db = cloudflareEnv.DB;

	if (!db) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	// Resolve the user's home grove to exclude self from search results
	const homeGrove = await getUserHomeGrove(db, locals.user.email);
	const excludeTenantId = homeGrove?.tenantId ?? "";

	// Rate limit: 30 searches per minute
	const threshold = createThreshold(cloudflareEnv, { identifier: locals.user.id });
	if (threshold) {
		const denied = await thresholdCheck(threshold, {
			key: `friends/search:${locals.user.id}`,
			limit: 30,
			windowSeconds: 60,
			failMode: "open",
		});
		if (denied) return denied;
	}

	const query = url.searchParams.get("q")?.trim()?.toLowerCase()?.slice(0, 64) ?? "";
	if (query.length < 1) {
		return json({ results: [] });
	}

	try {
		const results = await searchTenants(db, query, excludeTenantId);
		return json({ results });
	} catch (error) {
		logGroveError("API", API_ERRORS.OPERATION_FAILED, {
			detail: "Friends search failed",
			cause: error,
		});
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API");
	}
};
