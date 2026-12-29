/**
 * Logout - Revoke SessionDO session and clear all auth cookies
 *
 * POST-only logout to prevent CSRF attacks. All logout UI uses
 * <form method="POST"> to submit here. GET redirects to home
 * as a graceful fallback for bookmarks or stale links.
 *
 * This endpoint:
 * 1. Calls GroveAuth /session/revoke to invalidate the SessionDO session
 * 2. Clears all auth-related cookies (grove_session, better-auth session)
 */

import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { AUTH_HUB_URL } from "@autumnsgrove/lattice/platform/config/auth";
import { env as cloudflareEnv } from "cloudflare:workers";

// GET → 302 to home: graceful fallback for bookmarks, stale links, etc.
// Does NOT perform logout — that requires POST to prevent CSRF.
export const GET: RequestHandler = async () => {
	redirect(302, "/");
};

/** POST logout handler (CSRF-safe, used by form submissions). */
export const POST: RequestHandler = async ({ url, cookies, platform }) => {
	// Determine if we're in production
	const isProduction = url.hostname !== "localhost" && url.hostname !== "127.0.0.1";

	// Cookie deletion options - must match domain where cookies were set
	const cookieOptions = {
		path: "/",
		...(isProduction ? { domain: ".grove.place" } : {}),
	};

	// Revoke SessionDO session via service binding (if available)
	const groveSession = cookies.get("grove_session");
	if (groveSession && cloudflareEnv.AUTH) {
		try {
			await cloudflareEnv.AUTH.fetch(`${AUTH_HUB_URL}/session/revoke`, {
				method: "POST",
				headers: { Cookie: `grove_session=${groveSession}` },
			});
		} catch (err) {
			// Log but don't fail - we still want to clear cookies
			console.error("[Logout] Failed to revoke SessionDO session:", err);
		}
	}

	// Clear all auth cookies
	cookies.delete("grove_session", cookieOptions); // SessionDO session

	// Clear Better Auth session cookies (both prefixed and unprefixed variants)
	// Production uses __Secure- prefix, development uses unprefixed
	cookies.delete("__Secure-better-auth.session_token", cookieOptions);
	cookies.delete("better-auth.session_token", cookieOptions);

	redirect(302, "/");
};
