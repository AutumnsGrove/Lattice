/**
 * Landing App Server Hooks
 *
 * Authentication via Heartwood SessionDO with D1 session fallback for legacy users.
 * Pulse observability instrumentation on all requests.
 */

import type { Handle } from "@sveltejs/kit/hooks";
import { sequence } from "@sveltejs/kit/hooks";
import { error } from "@sveltejs/kit";
import { validateCSRF } from "@autumnsgrove/lattice/utils";
import {
	getCookie,
	extractSessionCookie,
	setSecurityHeaders,
	validateGroveSession,
} from "@autumnsgrove/lattice/server";
import {
	pulseHandle,
	createPulseFlushHook,
	createPulseErrorHook,
} from "@autumnsgrove/lattice/pulse";
import { configureWayfinder } from "@autumnsgrove/lattice/platform/config/wayfinder";

interface SessionRow {
	id: string;
	user_id: string;
	expires_at: string;
}

interface UserRow {
	id: string;
	email: string;
	is_admin: number;
}

const landingHandle: Handle = async ({ event, resolve }) => {
	// Seed the one Wayfinder list from this deployment's bindings.
	configureWayfinder(event.platform?.env as { WAYFINDER_EMAILS?: string } | undefined);

	// Initialize user as null
	event.locals.user = null;

	// CSRF validation for state-changing requests
	if (["POST", "PUT", "DELETE", "PATCH"].includes(event.request.method)) {
		if (!validateCSRF(event.request)) {
			throw error(403, "Cross-site request blocked");
		}
	}

	// Skip DB access for prerendered routes
	// (adapter-cloudflare throws when accessing platform.env during prerendering)
	const routeId = event.route.id;
	const isPrerenderedRoute =
		routeId === "/knowledge" ||
		routeId?.startsWith("/knowledge/") ||
		routeId?.startsWith("/api/kb/"); // Waystone excerpt API
	if (isPrerenderedRoute) {
		return resolve(event);
	}

	// Create a D1 session for consistent reads within this request
	if (event.platform?.env?.DB) {
		event.locals.dbSession = event.platform.env.DB.withSession();
	}

	const cookieHeader = event.request.headers.get("cookie");

	// =========================================================================
	// AUTHENTICATION (Heartwood SessionDO)
	// =========================================================================
	// Try grove_session cookie first, also check Better Auth session cookies (OAuth flow)
	const sessionCookie = extractSessionCookie(cookieHeader);

	if (sessionCookie && event.platform?.env?.AUTH) {
		try {
			// Pass full cookie header so GroveAuth can find whichever session cookie exists
			const response = await validateGroveSession(
				event.platform.env.AUTH,
				event.request,
				sessionCookie,
				cookieHeader || "",
				event.platform?.context?.waitUntil?.bind(event.platform.context),
			);

			if (response?.ok) {
				const data = (await response.json()) as {
					valid: boolean;
					user?: {
						id: string;
						email: string;
						name: string;
						avatarUrl: string;
						isAdmin: boolean;
					};
				};

				if (data.valid && data.user) {
					event.locals.user = {
						id: data.user.id,
						email: data.user.email,
						name: data.user.name || null,
						is_admin: data.user.isAdmin,
					};
					return resolve(event);
				}
			}
		} catch (err) {
			console.error("[Auth] SessionDO validation error:", err);
		}
	}

	// =========================================================================
	// FALLBACK: Legacy D1 Session (for backwards compatibility)
	// =========================================================================
	const sessionId = event.cookies.get("session");
	if (!sessionId || !event.locals.dbSession) {
		return resolve(event);
	}

	try {
		const dbSession = event.locals.dbSession;

		// Get session and check if it's valid using the D1 session
		const session = await dbSession
			.prepare('SELECT * FROM sessions WHERE id = ? AND expires_at > datetime("now")')
			.bind(sessionId)
			.first<SessionRow>();

		if (!session) {
			// Clear invalid session cookie with proper attributes
			event.cookies.delete("session", {
				path: "/",
				httpOnly: true,
				secure: true,
			});
			return resolve(event);
		}

		// Get user using the same D1 session for consistency
		const user = await dbSession
			.prepare("SELECT * FROM users WHERE id = ?")
			.bind(session.user_id)
			.first<UserRow>();

		if (user) {
			event.locals.user = {
				id: user.id,
				email: user.email,
				name: null, // Legacy D1 sessions don't store name
				is_admin: user.is_admin === 1,
			};
		}
	} catch (error) {
		console.error("[Auth Hook Error]", error);
	}

	const response = await resolve(event);

	setSecurityHeaders(response);

	// CSP for landing page
	const csp = [
		"default-src 'self'",
		"script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' https://cdn.grove.place data: blob:",
		"font-src 'self' https://cdn.grove.place",
		"connect-src 'self' https://*.grove.place https://challenges.cloudflare.com",
		"frame-src https://challenges.cloudflare.com",
		"frame-ancestors 'none'",
		"upgrade-insecure-requests",
	].join("; ");

	response.headers.set("Content-Security-Policy", csp);

	return response;
};

export const handle = sequence(
	pulseHandle({ app: "landing" }),
	landingHandle,
	createPulseFlushHook(),
);
export const handleError = createPulseErrorHook({ app: "landing" });
