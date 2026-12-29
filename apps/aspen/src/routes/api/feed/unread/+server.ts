/**
 * GET /api/feed/unread — how many entries have landed since this reader last looked.
 */

import type { RequestHandler } from "./$types";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { askFeed, feedFor } from "#lib/server/feed.js";

export const GET: RequestHandler = async ({ platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const feed = feedFor(platform?.env, locals.user.id);
	if (!feed) throwGroveError(503, API_ERRORS.SERVICE_UNAVAILABLE, "API");

	return askFeed(feed, "/feed/unread");
};
