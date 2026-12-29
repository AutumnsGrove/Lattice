/**
 * POST /api/reeds/[slug]/[commentId]/moderate — Moderate a comment
 *
 * Blog author only. Approve, reject, spam-flag, or block the commenter.
 */

import { json } from "@sveltejs/kit";
import { sanitizeObject } from "@autumnsgrove/lattice/utils/validation";
import { getTenantDb } from "@autumnsgrove/lattice/server/services/database";
import { getVerifiedTenantId } from "@autumnsgrove/lattice/auth/session";
import { emitPulseEvent } from "@autumnsgrove/lattice/pulse";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import {
	getCommentById,
	moderateComment,
	blockCommenter,
} from "@autumnsgrove/lattice/server/services/reeds";
import type { RequestHandler } from "./$types.js";
import { env as cloudflareEnv } from "cloudflare:workers";

interface ModerateInput {
	action?: string;
	note?: string;
}

export const POST: RequestHandler = async ({ params, request, platform, locals }) => {
	if (!locals.user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	if (!cloudflareEnv.DB) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	if (!locals.tenantId) {
		throwGroveError(400, API_ERRORS.TENANT_CONTEXT_REQUIRED, "API");
	}

	const { commentId } = params;

	try {
		// Verify the user owns this blog
		const tenantId = await getVerifiedTenantId(cloudflareEnv.DB, locals.tenantId, locals.user);

		const tenantDb = getTenantDb(cloudflareEnv.DB, { tenantId });

		const comment = await getCommentById(tenantDb, commentId);
		if (!comment) {
			throwGroveError(404, API_ERRORS.COMMENT_NOT_FOUND, "API");
		}

		const data = sanitizeObject(await request.json()) as ModerateInput;

		const validActions = ["approve", "reject", "spam", "block_user"];
		if (!data.action || !validActions.includes(data.action)) {
			throwGroveError(400, API_ERRORS.VALIDATION_FAILED, "API");
		}

		// Cap moderation note length to prevent abuse
		const note = data.note ? data.note.slice(0, 500) : undefined;

		if (data.action === "block_user") {
			// Block the commenter AND reject this comment
			await blockCommenter(cloudflareEnv.DB, tenantId, comment.author_id, note);
			await moderateComment(tenantDb, commentId, "reject", locals.user.id, "User blocked");

			return json({
				success: true,
				message: "User blocked and comment rejected.",
			});
		}

		// Standard moderation action
		await moderateComment(
			tenantDb,
			commentId,
			data.action as "approve" | "reject" | "spam",
			locals.user.id,
			note,
		);

		emitPulseEvent("comment.moderated", {
			app: "aspen",
			route: `/api/reeds/${params.slug}/${params.commentId}/moderate`,
			tenant_id: tenantId,
			metadata: { comment_id: commentId, action: data.action },
		});

		const messages: Record<string, string> = {
			approve: "Comment approved and now visible.",
			reject: "Comment rejected.",
			spam: "Comment marked as spam.",
		};

		return json({
			success: true,
			message: messages[data.action] || "Comment moderated.",
		});
	} catch (err) {
		if ((err as { status?: number }).status) throw err;
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", { cause: err });
	}
};
