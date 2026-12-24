/**
 * GET /api/subscriptions — every grove this reader subscribes to.
 *
 * The People column in Lantern needs the whole list, not a yes/no per grove: a
 * subscription with no new posts still belongs in the column, and asking
 * `/api/feed` for it would lose exactly the silent groves a reader is most
 * likely to have forgotten (#1907).
 *
 * User-scoped, like the rest of this API — `locals.user.id` is the reader, and
 * the grove being served has nothing to do with whose subscriptions these are.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { getUserSubscriptions } from "@autumnsgrove/lattice/server/services/subscriptions";

export const GET: RequestHandler = async ({ platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	if (!platform?.env?.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	const subscriptions = await getUserSubscriptions(platform.env.DB, locals.user.id);

	return json({
		items: subscriptions.map((subscription) => ({
			tenantId: subscription.targetTenantId,
			name: subscription.groveName,
			subdomain: subscription.groveSubdomain,
			subscribedAt: subscription.createdAt,
		})),
	});
};
