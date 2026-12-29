/**
 * POST /api/feed/mark-read — the reader has seen the feed.
 */

import type { RequestHandler } from "./$types";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { askFeed, feedFor } from "#lib/server/feed.js";
import { env as cloudflareEnv } from "cloudflare:workers";

export const POST: RequestHandler = async ({ platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const feed = feedFor(cloudflareEnv, locals.user.id);
	if (!feed) throwGroveError(503, API_ERRORS.SERVICE_UNAVAILABLE, "API");

	return askFeed(feed, "/feed/mark-read", { method: "POST" });
};
