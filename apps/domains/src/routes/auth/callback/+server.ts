/**
 * OAuth Callback - Handle Better Auth authentication response
 *
 * With Better Auth, the OAuth flow is handled entirely by GroveAuth.
 * This callback:
 * 1. Verifies the Better Auth session cookie was set
 * 2. Fetches user info from Better Auth's session endpoint
 * 3. Creates/updates local user in D1 (domains has its own user management)
 * 4. Creates local session in D1
 * 5. Redirects to the requested destination
 *
 * NOTE: Domains keeps local D1 session storage because it needs local user
 * management for domain-specific features.
 */

import { redirect, error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { createSession, getOrCreateUser } from "#lib/server/db.js";
import { sanitizeReturnTo } from "@autumnsgrove/lattice/utils/grove-url";
import { env as cloudflareEnv } from "cloudflare:workers";

// =============================================================================
// Constants
// =============================================================================

/** Better Auth session cookie names (production uses __Secure- prefix) */
const BETTER_AUTH_COOKIE = "better-auth.session_token";
const BETTER_AUTH_COOKIE_SECURE = "__Secure-better-auth.session_token";

// =============================================================================
// Error Messages
// =============================================================================

const ERROR_MESSAGES: Record<string, string> = {
	access_denied: "You cancelled the login process",
	auth_failed: "Authentication failed, please try again",
	no_session: "Session was not created, please try again",
	userinfo_failed: "Unable to retrieve your account information",
	network_error: "Unable to connect to authentication service, please try again",
};

function getFriendlyErrorMessage(errorCode: string): string {
	return ERROR_MESSAGES[errorCode] || "An error occurred during login";
}

// =============================================================================
// Handler
// =============================================================================

export const GET: RequestHandler = async ({ url, cookies, platform }) => {
	if (!cloudflareEnv.DB || !cloudflareEnv.AUTH) {
		throw error(500, "Database or auth service not available");
	}

	// Check for error from OAuth provider
	const errorParam = url.searchParams.get("error");
	if (errorParam) {
		console.error("[Auth Callback] Error from provider:", errorParam);
		const friendlyMessage = getFriendlyErrorMessage(
			errorParam === "access_denied" ? "access_denied" : "auth_failed",
		);
		throw redirect(302, `/arbor/login?error=${encodeURIComponent(friendlyMessage)}`);
	}

	// Get return URL from query params (set by LoginGraft), sanitized to prevent open redirects
	const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), "/arbor");

	// Verify Better Auth session cookie was set
	// Check both prefixed (production HTTPS) and unprefixed (development) variants
	const sessionToken = cookies.get(BETTER_AUTH_COOKIE_SECURE) || cookies.get(BETTER_AUTH_COOKIE);

	if (!sessionToken) {
		console.warn("[Auth Callback] No session cookie found");
		throw redirect(
			302,
			`/arbor/login?error=${encodeURIComponent(getFriendlyErrorMessage("no_session"))}`,
		);
	}

	// Fetch user info from Better Auth's session endpoint via service binding
	// Forward whichever cookie name the token was actually read from
	const cookieName = cookies.get(BETTER_AUTH_COOKIE_SECURE)
		? BETTER_AUTH_COOKIE_SECURE
		: BETTER_AUTH_COOKIE;
	try {
		const sessionResponse = await cloudflareEnv.AUTH.fetch(
			"https://login.grove.place/api/auth/session",
			{
				headers: {
					Cookie: `${cookieName}=${sessionToken}`,
				},
			},
		);

		if (!sessionResponse.ok) {
			console.error("[Auth Callback] Failed to get session:", sessionResponse.status);
			throw redirect(
				302,
				`/arbor/login?error=${encodeURIComponent(getFriendlyErrorMessage("auth_failed"))}`,
			);
		}

		const sessionData = (await sessionResponse.json()) as {
			user?: {
				email?: string;
				id?: string;
				name?: string;
			};
		};

		if (!sessionData.user?.email) {
			console.error("[Auth Callback] No user email in session response");
			throw redirect(
				302,
				`/arbor/login?error=${encodeURIComponent(getFriendlyErrorMessage("userinfo_failed"))}`,
			);
		}

		const { DB } = cloudflareEnv;
		const userEmail = sessionData.user.email;

		// Create or get local user in domains D1 database
		const user = await getOrCreateUser(DB, userEmail);

		// Create local session in D1
		// Note: We don't store OAuth tokens anymore - Better Auth handles that
		const session = await createSession(DB, user.id);

		// Set local session cookie (domains uses its own session management)
		cookies.set("session", session.id, {
			path: "/",
			httpOnly: true,
			secure: true,
			sameSite: "lax",
			maxAge: 60 * 60 * 24 * 30, // 30 days
		});

		console.log(
			"[Auth Callback] Success, user:",
			userEmail?.replace(/(.{2}).*(@.*)/, "$1***$2") ?? "unknown",
			"redirecting to:",
			returnTo,
		);
		throw redirect(302, returnTo);
	} catch (err) {
		// Re-throw redirects (SvelteKit uses throw for control flow)
		if (
			err &&
			typeof err === "object" &&
			"status" in err &&
			(err.status === 302 || err.status === 303)
		) {
			throw err;
		}

		// Handle network errors specifically (fetch failures, timeouts, etc.)
		const isNetworkError =
			err instanceof TypeError || (err instanceof Error && err.message.includes("fetch"));

		if (isNetworkError) {
			console.error("[Auth Callback] Network error fetching session:", err);
			throw redirect(
				302,
				`/arbor/login?error=${encodeURIComponent(getFriendlyErrorMessage("network_error"))}`,
			);
		}

		console.error("[Auth Callback] Error:", err);
		throw redirect(
			302,
			`/arbor/login?error=${encodeURIComponent(getFriendlyErrorMessage("auth_failed"))}`,
		);
	}
};
