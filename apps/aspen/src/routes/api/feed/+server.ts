/**
 * GET /api/feed — recent posts from the groves this reader follows (#1548).
 *
 * A pass-through to the reader's FeedDO, which owns cursor pagination. Following
 * means an email subscription: the same list that decides who gets the digest, so
 * unfollowing here and unsubscribing are one action.
 */

import type { RequestHandler } from "./$types";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { askFeed, feedFor } from "#lib/server/feed.js";

export const GET: RequestHandler = async ({ url, platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const feed = feedFor(platform?.env, locals.user.id);
	if (!feed) throwGroveError(503, API_ERRORS.SERVICE_UNAVAILABLE, "API");

	return askFeed(feed, `/feed${url.search}`);
};
