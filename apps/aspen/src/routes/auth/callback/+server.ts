/**
 * OAuth Callback - Handle Better Auth authentication response
 *
 * With Better Auth, the OAuth flow is handled entirely by GroveAuth.
 * This callback just verifies the session cookie was set and redirects
 * to the requested destination.
 *
 * Flow:
 * 1. User clicks "Sign in with Google" → redirects to Better Auth
 * 2. Better Auth handles OAuth with Google
 * 3. Better Auth sets session cookie and redirects here
 * 4. We verify cookie exists and redirect to /admin (or returnTo)
 *
 * USER PERSISTENCE NOTE:
 * This engine callback does NOT manage user records—it only verifies the
 * session cookie exists. User persistence is handled differently per package:
 * - GroveAuth (Better Auth): Creates/manages users in its own database
 * - Domains package: Fetches user from GroveAuth and syncs to local D1
 * - Landing/Engine: No local user storage, session is validated via cookie
 *
 * If a tenant app needs local user records, it should implement its own
 * callback (like domains does) that fetches from GroveAuth's session endpoint.
 */

import { redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold/factory";
import { thresholdCheck } from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { getClientIP } from "@autumnsgrove/lattice/platform/threshold/worker";
import { getEndpointLimitByKey } from "@autumnsgrove/lattice/platform/threshold/config";
import { AUTH_COOKIE_NAMES } from "@autumnsgrove/lattice/auth/login";
import {
	AUTH_ERRORS,
	getAuthError,
	logAuthError,
	buildErrorParams,
} from "@autumnsgrove/lattice/auth/errors";
import { sanitizeReturnTo } from "@autumnsgrove/lattice/utils/grove-url";
import { env as cloudflareEnv } from "cloudflare:workers";

// =============================================================================
// Handler
// =============================================================================

export const GET: RequestHandler = async ({ url, cookies, platform, request }) => {
	// Rate limiting
	const threshold = createThreshold(cloudflareEnv);
	if (threshold) {
		const clientIp = getClientIP(request);
		const limitConfig = getEndpointLimitByKey("auth/callback");
		const denied = await thresholdCheck(threshold, {
			key: `auth/callback:${clientIp}`,
			...limitConfig,
			failMode: "closed",
		});
		if (denied) {
			console.warn("[Auth Callback] Rate limited:", { ip: clientIp });
			return denied;
		}
	}

	// Check for error from OAuth provider
	const errorParam = url.searchParams.get("error");
	if (errorParam) {
		const authError = getAuthError(errorParam);
		logAuthError(authError, {
			oauthError: errorParam,
			ip: getClientIP(request),
			path: url.pathname,
		});
		throw redirect(302, `/auth/login?${buildErrorParams(authError)}`);
	}

	// Get return URL from query params (set by LoginGraft), sanitized to prevent open redirects
	const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), "/arbor");

	// Verify Better Auth session cookie was set
	// Better Auth uses __Secure- prefix in production (HTTPS)
	// Check both prefixed and unprefixed names for compatibility
	const sessionToken =
		cookies.get(AUTH_COOKIE_NAMES.betterAuthSessionSecure) ||
		cookies.get(AUTH_COOKIE_NAMES.betterAuthSession);

	if (!sessionToken) {
		const authError = AUTH_ERRORS.NO_SESSION;
		logAuthError(authError, {
			ip: getClientIP(request),
			path: url.pathname,
		});
		throw redirect(302, `/auth/login?${buildErrorParams(authError)}`);
	}

	// Success! Redirect to the requested destination
	throw redirect(302, returnTo);
};
