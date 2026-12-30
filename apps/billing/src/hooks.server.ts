import type { Handle } from "@sveltejs/kit/hooks";
import { sequence } from "@sveltejs/kit/hooks";
import { isGreenhouseMode, GREENHOUSE_AUTH } from "#lib/greenhouse.js";
import {
	isGroveOrigin,
	isLocalOrigin,
	setSecurityHeaders,
	extractSessionCookie,
	validateGroveSession,
} from "@autumnsgrove/lattice/server";
import {
	pulseHandle,
	createPulseFlushHook,
	createPulseErrorHook,
} from "@autumnsgrove/lattice/pulse";
import { env as cloudflareEnv, waitUntil } from "cloudflare:workers";

/**
 * Server hooks for the Billing app
 *
 * Security headers are set here. CSRF protection is handled by SvelteKit's
 * built-in csrf.trustedOrigins (configured in svelte.config.js).
 * CSP with nonces is handled by SvelteKit's kit.csp config.
 *
 * CORS: The billing hub proxies webhook requests and may receive cross-origin
 * requests from tenant sites redirecting to billing flows. API routes under
 * /api/ get CORS headers for *.grove.place origins.
 *
 * Session validation: For non-API routes, the AUTH service binding validates
 * the user's session cookie and populates locals.tenantId/userId.
 *
 * Lightweight — no DB binding. Session data comes from Heartwood.
 */

/** Check if a request path is an API route that needs CORS */
function isApiRoute(path: string): boolean {
	return path.startsWith("/api/");
}

/** Build CORS headers for a validated origin */
function getCorsHeaders(origin: string): Record<string, string> {
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Allow-Credentials": "true",
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type, Stripe-Signature",
		"Access-Control-Max-Age": "86400",
	};
}

/**
 * Validate session via AUTH service binding (Heartwood SessionDO).
 * Uses POST /session/validate — the same endpoint Landing and other
 * Grove properties use. This correctly handles grove_session cookies
 * as well as Better Auth session cookies from OAuth flows.
 */
async function validateSession(
	auth: Fetcher,
	request: Request,
	cookieHeader: string | null,
	waitUntil?: (promise: Promise<unknown>) => void,
): Promise<{ tenantId: string; userId: string } | undefined> {
	if (!cookieHeader) return undefined;

	const sessionCookie = extractSessionCookie(cookieHeader);
	if (!sessionCookie) return undefined;

	try {
		const response = await validateGroveSession(
			auth,
			request,
			sessionCookie,
			cookieHeader,
			waitUntil,
		);

		if (!response?.ok) return undefined;

		const data = (await response.json()) as {
			valid?: boolean;
			user?: { id?: string; tenantId?: string };
		};

		if (!data.valid || !data.user) return undefined;

		const userId = data.user.id;
		const tenantId = data.user.tenantId;

		if (!userId || !tenantId) return undefined;

		return { tenantId, userId };
	} catch {
		return undefined;
	}
}

const billingHandle: Handle = async ({ event, resolve }) => {
	const { request, url, platform } = event;
	const origin = request.headers.get("Origin");
	const isApi = isApiRoute(url.pathname);
	const isAllowedOrigin = !!origin && (isGroveOrigin(origin) || isLocalOrigin(origin));

	// Handle CORS preflight (OPTIONS) for API routes
	if (isApi && request.method === "OPTIONS" && isAllowedOrigin) {
		return new Response(null, {
			status: 204,
			headers: getCorsHeaders(origin),
		});
	}

	// Validate session for non-API, non-webhook routes
	if (!isApi && cloudflareEnv.AUTH) {
		const cookieHeader = request.headers.get("Cookie");
		const session = await validateSession(
			cloudflareEnv.AUTH,
			request,
			cookieHeader,
			waitUntil,
		);
		if (session) {
			event.locals.tenantId = session.tenantId;
			event.locals.userId = session.userId;
		}
	}

	// Greenhouse Mode: mock auth when toggle is active (dev/test only)
	if (!isApi && !event.locals.tenantId && isGreenhouseMode(event.cookies, platform)) {
		event.locals.tenantId = GREENHOUSE_AUTH.tenantId;
		event.locals.userId = GREENHOUSE_AUTH.userId;
	}

	const response = await resolve(event);

	// Add CORS headers to API route responses for allowed origins
	if (isApi && isAllowedOrigin) {
		const corsHeaders = getCorsHeaders(origin);
		for (const [key, value] of Object.entries(corsHeaders)) {
			response.headers.set(key, value);
		}
		response.headers.append("Vary", "Origin");
	}

	// Security headers (CSP is handled by SvelteKit's kit.csp config with nonces)
	setSecurityHeaders(response);

	return response;
};

export const handle = sequence(
	pulseHandle({ app: "billing" }),
	billingHandle,
	createPulseFlushHook(),
);
export const handleError = createPulseErrorHook({ app: "billing" });
