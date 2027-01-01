/**
 * Turnstile Verification Endpoint (Shade)
 *
 * POST /api/verify/turnstile
 *
 * Validates a Turnstile token and sets a verification cookie.
 * Cookie lasts 30 days, shared across all *.grove.place subdomains.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
	verifyTurnstileToken,
	writeVerificationCookie,
} from "@autumnsgrove/lattice/server/services/turnstile";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold/factory";
import { thresholdCheck } from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { getClientIP } from "@autumnsgrove/lattice/platform/threshold/worker";
import { API_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

export const POST: RequestHandler = async ({ request, cookies }) => {
	// Get the token from the request body
	let token: string;

	try {
		const body = (await request.json()) as Record<string, unknown>;
		token = body.token as string;
	} catch {
		throwGroveError(400, API_ERRORS.INVALID_REQUEST_BODY, "API");
	}

	if (!token) {
		throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "API");
	}

	// Rate limit Turnstile verification (each call hits Cloudflare API)
	const threshold = createThreshold(cloudflareEnv);
	if (threshold) {
		const denied = await thresholdCheck(threshold, {
			key: `turnstile:${getClientIP(request)}`,
			limit: 10,
			windowSeconds: 60, // 1 minute
			failMode: "open",
		});
		if (denied) return denied;
	}

	// Get the secret key from environment
	const secretKey = (cloudflareEnv as Record<string, unknown>)?.TURNSTILE_SECRET_KEY as
		| string
		| undefined;

	if (!secretKey) {
		console.error("Turnstile: TURNSTILE_SECRET_KEY not configured");
		throwGroveError(500, API_ERRORS.TURNSTILE_NOT_CONFIGURED, "API");
	}

	// Get the user's IP for additional validation
	const remoteip =
		request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || undefined;

	// Verify the token with Cloudflare
	const result = await verifyTurnstileToken({
		token,
		secretKey,
		remoteip,
	});

	if (!result.success) {
		console.warn("Turnstile verification failed:", result["error-codes"]);
		throwGroveError(403, API_ERRORS.HUMAN_VERIFICATION_FAILED, "API");
	}

	// One writer for this cookie, shared with Plant's signup gate. A hand-rolled
	// Set-Cookie here used to keep `:` verbatim while Plant's percent-encoded it,
	// and the two readers in Aspen disagreed about what they were looking at (#1997).
	await writeVerificationCookie(cookies, secretKey);

	return json({ success: true, message: "Verification successful" });
};
