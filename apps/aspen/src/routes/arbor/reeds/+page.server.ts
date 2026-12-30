/**
 * Arbor Reeds — Comment Moderation & Management
 *
 * Loads pending comments, private replies, moderated comments,
 * blocked users, and comment settings for the blog author.
 */

import { getTenantDb } from "@autumnsgrove/lattice/server/services/database";
import {
	getPendingComments,
	getAllPrivateReplies,
	getModeratedComments,
	getCommentSettings,
	getBlockedCommenters,
	type CommentRecord,
	type CommentSettingsRecord,
	type BlockedCommenterRecord,
} from "@autumnsgrove/lattice/server/services/reeds";
import type { PageServerLoad } from "./$types.js";
import { env as cloudflareEnv } from "cloudflare:workers";

interface PostLookup {
	id: string;
	slug: string;
	title: string;
}

export const load: PageServerLoad = async ({ platform, locals, parent }) => {
	await parent();

	if (!locals.tenantId || !cloudflareEnv.DB) {
		return {
			pending: [],
			replies: [],
			moderated: [],
			blocked: [],
			settings: null,
			postMap: {},
		};
	}

	const tenantDb = getTenantDb(cloudflareEnv.DB, {
		tenantId: locals.tenantId,
	});

	const [pending, replies, moderated, blocked, settings, posts] = await Promise.all([
		getPendingComments(tenantDb).catch((err) => {
			console.error("[Reeds] Failed to load pending comments:", err);
			return [] as CommentRecord[];
		}),
		getAllPrivateReplies(tenantDb).catch((err) => {
			console.error("[Reeds] Failed to load private replies:", err);
			return [] as CommentRecord[];
		}),
		getModeratedComments(tenantDb).catch((err) => {
			console.error("[Reeds] Failed to load moderated comments:", err);
			return [] as CommentRecord[];
		}),
		getBlockedCommenters(cloudflareEnv.DB, locals.tenantId).catch((err) => {
			console.error("[Reeds] Failed to load blocked users:", err);
			return [] as BlockedCommenterRecord[];
		}),
		getCommentSettings(tenantDb).catch((err) => {
			console.error("[Reeds] Failed to load settings:", err);
			return null;
		}),
		tenantDb
			.queryMany<PostLookup>("posts", undefined, [], {
				orderBy: "created_at DESC",
				limit: 500,
			})
			.catch((err) => {
				console.error("[Reeds] Failed to load posts:", err);
				return [] as PostLookup[];
			}),
	]);

	// Build a post lookup map for display
	const postMap: Record<string, { slug: string; title: string }> = {};
	for (const post of posts) {
		postMap[post.id] = { slug: post.slug, title: post.title };
	}

	return {
		pending,
		replies,
		moderated,
		blocked,
		settings,
		postMap,
	};
};
