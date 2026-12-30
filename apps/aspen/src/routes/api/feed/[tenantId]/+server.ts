/**
 * DELETE /api/feed/[tenantId] — unfollow a grove (#1548).
 *
 * One action, two consequences, and the UI says so: the reader stops hearing from
 * this grove by email *and* the grove's posts leave their feed. Following is the
 * subscription, so there is nothing else to turn off.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { API_ERRORS, logGroveError, throwGroveError } from "@autumnsgrove/lattice/errors";
import { unsubscribe } from "@autumnsgrove/lattice/server/services/subscriptions";
import { askFeed, feedFor } from "#lib/server/feed.js";
import { env as cloudflareEnv } from "cloudflare:workers";

export const DELETE: RequestHandler = async ({ params, platform, locals }) => {
	if (!locals.user) throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");

	const tenantId = params.tenantId;
	if (!tenantId) throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "API");

	const db = cloudflareEnv.DB;
	if (!db) throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");

	try {
		// Email first: if this fails, nothing has changed and the reader can retry.
		const removed = await unsubscribe(db, locals.user.id, tenantId);

		// Then the feed. A DO that cannot be reached must not undo the unsubscribe —
		// the mail stopping is the promise that matters.
		const feed = feedFor(cloudflareEnv, locals.user.id);
		if (feed) {
			try {
				await askFeed(feed, `/tenant/${encodeURIComponent(tenantId)}`, { method: "DELETE" });
			} catch (err) {
				logGroveError("API", API_ERRORS.OPERATION_FAILED, {
					detail: "Feed cleanup after unfollow failed; the subscription is gone",
					cause: err,
				});
			}
		}

		return json({ success: true, following: false, removed });
	} catch (error) {
		if (error && typeof error === "object" && "status" in error) throw error;
		logGroveError("API", API_ERRORS.OPERATION_FAILED, {
			detail: "Unfollow failed",
			cause: error,
		});
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API");
	}
};
