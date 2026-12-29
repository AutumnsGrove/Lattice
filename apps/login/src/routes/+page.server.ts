/**
 * Login Page — Server Actions
 *
 * Handles Google OAuth entirely server-side.
 *
 * By running this as a SvelteKit form action:
 * - No JavaScript required for sign-in
 * - The redirect cookie is HttpOnly
 * - All auth logic runs in the Cloudflare Worker isolate alongside everything else
 */

import { redirect, fail } from "@sveltejs/kit";
import { dev } from "$app/env";
import type { Actions } from "./$types";
import { logGroveError } from "@autumnsgrove/lattice/errors";
import { clientIpHeaders } from "@autumnsgrove/lattice/server";
import { validateRedirectUrl } from "#lib/redirect.js";
import { LOGIN_ERRORS } from "#lib/errors.js";
import {
	EMAIL_CODE_MESSAGES,
	normalizeEmail,
	normalizeCode,
	messageForSendFailure,
	messageForVerifyFailure,
	isRefusal,
	statusForUpstreamFailure,
} from "#lib/email-code.js";

const DEFAULT_AUTH_URL = "https://login.grove.place";

/**
 * Parsed representation of a Set-Cookie header string.
 * Used to forward cookies that Heartwood sets (e.g. better-auth.oauth_state)
 * when the auth flow is initiated from a server-side form action rather than
 * a client-side fetch.
 */
type SetCookieOpts = {
	path: string;
	httpOnly?: boolean;
	secure?: boolean;
	sameSite?: "strict" | "lax" | "none";
	maxAge?: number;
	domain?: string;
};

function parseRawSetCookie(
	raw: string,
): { name: string; value: string; options: SetCookieOpts } | null {
	const parts = raw.split(";").map((p) => p.trim());
	const first = parts[0];
	if (!first) return null;

	const eqIdx = first.indexOf("=");
	if (eqIdx === -1) return null;

	const name = first.slice(0, eqIdx);
	const value = first.slice(eqIdx + 1);
	const options: SetCookieOpts = { path: "/" };

	for (const attr of parts.slice(1)) {
		const lower = attr.toLowerCase();
		if (lower === "httponly") options.httpOnly = true;
		else if (lower === "secure") options.secure = true;
		else if (lower.startsWith("samesite=")) {
			const sv = attr.split("=")[1]?.toLowerCase();
			if (sv === "strict" || sv === "lax" || sv === "none") {
				options.sameSite = sv;
			}
		} else if (lower.startsWith("path=")) {
			options.path = attr.split("=")[1] ?? "/";
		} else if (lower.startsWith("max-age=")) {
			options.maxAge = parseInt(attr.split("=")[1] ?? "0", 10);
		} else if (lower.startsWith("domain=")) {
			options.domain = attr.split("=")[1];
		}
	}

	return { name, value, options };
}

/**
 * POST JSON to a Heartwood Better Auth endpoint over the AUTH service binding.
 *
 * Service-binding requests carry no client IP of their own, so Better Auth's
 * per-IP rate limits would otherwise put every Wanderer in one shared bucket.
 * We forward the platform-derived address (never a client-supplied header),
 * setting both `cf-connecting-ip` and `x-real-ip` — Cloudflare regenerates the
 * first from the second on a Worker subrequest, so either one alone loses.
 */
function postToHeartwood(
	env: NonNullable<App.Platform["env"]>,
	origin: string,
	clientIp: string,
	path: string,
	body: Record<string, string>,
): Promise<Response> {
	const authBaseUrl = env.GROVEAUTH_URL ?? DEFAULT_AUTH_URL;
	return env.AUTH.fetch(`${authBaseUrl}${path}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: origin,
			...clientIpHeaders(clientIp),
		},
		body: JSON.stringify(body),
		redirect: "manual",
	});
}

/**
 * Ask Heartwood whether the session we just issued is honoured at all.
 *
 * A ban is enforced when a session is *validated*, not when it is created, so a
 * banned Wanderer signs in successfully and is then treated as signed out — the
 * cookies exist and mean nothing. Login is the only place that can turn that
 * into an answer instead of a loop (#1719).
 *
 * Returns `"banned"` only on a definite refusal; anything else (network, 5xx,
 * a malformed body) returns null and the sign-in proceeds exactly as before.
 */
async function sessionRefusal(
	env: NonNullable<App.Platform["env"]>,
	cookieHeader: string,
	clientIp: string,
): Promise<"banned" | null> {
	if (!cookieHeader) return null;

	const authBaseUrl = env.GROVEAUTH_URL ?? DEFAULT_AUTH_URL;
	try {
		const response = await env.AUTH.fetch(`${authBaseUrl}/session/validate`, {
			method: "POST",
			headers: {
				Cookie: cookieHeader,
				"Content-Type": "application/json",
				...clientIpHeaders(clientIp),
			},
			body: "{}",
			redirect: "manual",
		});
		if (!response.ok) return null;
		const body = (await response.json()) as { reason?: string };
		return body.reason === "banned" ? "banned" : null;
	} catch (err) {
		logGroveError("Login", LOGIN_ERRORS.EMAIL_CODE_VERIFY_UNAVAILABLE, { cause: err });
		return null;
	}
}

/** The auth cookies this hub issues, as a Cookie header for Heartwood. */
function authCookieHeader(cookies: { name: string; value: string }[]): string {
	return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

export const actions: Actions = {
	/**
	 * Email code, step 1 — ask Heartwood to email a 6-digit code.
	 *
	 * One flow for sign-in and sign-up: Heartwood creates the account the first
	 * time a code is proven. Always answers the same way whether or not the email
	 * already has an account, so this can't be used to probe for registered emails.
	 */
	sendCode: async ({ request, platform, url, getClientAddress }) => {
		const formData = await request.formData();
		const redirectTo = validateRedirectUrl(formData.get("redirect")?.toString(), dev);
		const email = normalizeEmail(formData.get("email"));

		if (!email) {
			return fail(400, { step: "email" as const, error: EMAIL_CODE_MESSAGES.INVALID_EMAIL });
		}
		if (!platform?.env?.AUTH) {
			return fail(503, {
				step: "email" as const,
				email,
				error: EMAIL_CODE_MESSAGES.SERVICE_UNAVAILABLE,
			});
		}

		let response: Response;
		try {
			response = await postToHeartwood(
				platform.env,
				url.origin,
				getClientAddress(),
				"/api/auth/email-otp/send-verification-otp",
				{ email, type: "sign-in" },
			);
		} catch (fetchErr) {
			logGroveError("Login", LOGIN_ERRORS.EMAIL_CODE_SEND_FAILED, { cause: fetchErr });
			return fail(503, { step: "email" as const, email, error: EMAIL_CODE_MESSAGES.SEND_FAILED });
		}

		if (!response.ok) {
			const status = statusForUpstreamFailure(response.status);
			// A refusal is not a fault. It gets its own state, with a way to appeal,
			// instead of "try again in a moment" for something that will never work (#1719).
			if (isRefusal(response.status)) {
				return fail(403, { state: "unavailable" as const, email });
			}
			logGroveError("Login", LOGIN_ERRORS.EMAIL_CODE_SEND_FAILED, { status: response.status });
			return fail(status, {
				step: "email" as const,
				email,
				error: messageForSendFailure(response.status),
			});
		}

		return { step: "code" as const, email, redirect: redirectTo };
	},

	/**
	 * Email code, step 2 — verify the code and finish signing in.
	 *
	 * On success Heartwood's session cookies are forwarded to the browser
	 * (scoped to .grove.place) and we hand off to /callback, exactly like Google.
	 */
	verifyCode: async ({ request, cookies, platform, url, getClientAddress }) => {
		const formData = await request.formData();
		const redirectTo = validateRedirectUrl(formData.get("redirect")?.toString(), dev);
		const email = normalizeEmail(formData.get("email"));
		const code = normalizeCode(formData.get("code"));

		if (!email) {
			return fail(400, { step: "email" as const, error: EMAIL_CODE_MESSAGES.INVALID_EMAIL });
		}
		if (!code) {
			return fail(400, {
				step: "code" as const,
				email,
				redirect: redirectTo,
				error: EMAIL_CODE_MESSAGES.INVALID_CODE_FORMAT,
			});
		}
		if (!platform?.env?.AUTH) {
			return fail(503, {
				step: "code" as const,
				email,
				redirect: redirectTo,
				error: EMAIL_CODE_MESSAGES.SERVICE_UNAVAILABLE,
			});
		}

		let response: Response;
		try {
			response = await postToHeartwood(
				platform.env,
				url.origin,
				getClientAddress(),
				"/api/auth/sign-in/email-otp",
				{ email, otp: code },
			);
		} catch (fetchErr) {
			logGroveError("Login", LOGIN_ERRORS.EMAIL_CODE_VERIFY_UNAVAILABLE, { cause: fetchErr });
			return fail(503, {
				step: "code" as const,
				email,
				redirect: redirectTo,
				error: EMAIL_CODE_MESSAGES.VERIFY_FAILED,
			});
		}

		if (!response.ok) {
			// Same refusal, second door: the account does not exist, and the hook that
			// would have created it said no. Read the code first — Better Auth answers a
			// burned-out code with a 403 too, and that is not a refusal.
			let errorCode: string | undefined;
			try {
				errorCode = ((await response.json()) as { code?: string }).code;
			} catch {
				/* non-JSON error body — fall through to the generic message */
			}
			if (isRefusal(response.status, errorCode)) {
				return fail(403, { state: "unavailable" as const, email });
			}
			return fail(statusForUpstreamFailure(response.status), {
				step: "code" as const,
				email,
				redirect: redirectTo,
				error: messageForVerifyFailure(response.status, errorCode),
			});
		}

		// Forward Heartwood's session cookies (better-auth.session_token + grove_session).
		// `encode` is identity: Better Auth's signed values are already URL-encoded, and
		// SvelteKit's default would encode them a second time and break the signature.
		const cfHeaders = response.headers as unknown as { getAll?(name: string): string[] };
		const setCookies = cfHeaders.getAll?.("set-cookie") ?? response.headers.getSetCookie();
		const issued: { name: string; value: string; options: SetCookieOpts }[] = [];
		for (const raw of setCookies) {
			const parsed = parseRawSetCookie(raw);
			if (parsed) {
				cookies.set(parsed.name, parsed.value, { ...parsed.options, encode: (v) => v });
				issued.push({ name: parsed.name, value: parsed.value, options: parsed.options });
			}
		}

		// The cookies exist either way. Whether they *mean* anything is decided by
		// validation, so ask before sending someone to a grove that will bounce them
		// straight back here (#1719).
		if (
			(await sessionRefusal(platform.env, authCookieHeader(issued), getClientAddress())) ===
			"banned"
		) {
			// Leave nothing behind: a cookie the hub refuses to honour is a cookie that
			// makes the next sign-in look like it half-worked. The deletion has to carry
			// the attributes the cookie was set with — a browser treats a different
			// `domain` as a different cookie, so `{ path: "/" }` alone leaves the
			// `domain=.grove.place` original exactly where it was.
			for (const cookie of issued) {
				const { path = "/", domain, secure, sameSite } = cookie.options;
				cookies.delete(cookie.name, {
					path,
					...(domain ? { domain } : {}),
					...(secure ? { secure } : {}),
					...(sameSite ? { sameSite } : {}),
				});
			}
			return fail(403, { state: "unavailable" as const, email });
		}

		throw redirect(302, `/callback?redirect=${encodeURIComponent(redirectTo)}`);
	},

	/**
	 * Google OAuth — triggers the OAuth redirect entirely server-side.
	 *
	 * Calls Heartwood via service binding to get the Google authorization URL,
	 * sets the redirect cookie (now HttpOnly), forwards the oauth_state cookie
	 * Better Auth generates, then redirects the browser to Google.
	 */
	google: async ({ request, cookies, platform, url, getClientAddress }) => {
		const formData = await request.formData();
		const redirectTo = validateRedirectUrl(formData.get("redirect")?.toString(), dev);
		// Relative URL — Heartwood resolves it against the login origin (login.grove.place).
		// Safe because AUTH is a service binding; this never becomes a public redirect target.
		const callbackURL = `/callback?redirect=${encodeURIComponent(redirectTo)}`;

		if (!platform?.env?.AUTH) {
			return fail(503, {
				provider: "google" as const,
				error: "Auth service unavailable. Please try again shortly.",
			});
		}

		// Set redirect cookie server-side — now HttpOnly.
		// Previously this required document.cookie because there was no server action
		// to call before the client-initiated OAuth navigation began.
		cookies.set("grove_auth_redirect", encodeURIComponent(redirectTo), {
			path: "/",
			maxAge: 600,
			sameSite: "lax",
			secure: true,
			httpOnly: true,
		});

		const authBaseUrl = platform.env.GROVEAUTH_URL ?? DEFAULT_AUTH_URL;
		let response: Response;
		try {
			response = await platform.env.AUTH.fetch(`${authBaseUrl}/api/auth/sign-in/social`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Origin: url.origin,
					...clientIpHeaders(getClientAddress()),
				},
				// Where Better Auth sends the browser when the OAuth round-trip fails.
				// Without this it lands on Better Auth's own /error page, which is a
				// different site with a different voice and no way to ask for help. A
				// refused identity is the one OAuth failure worth naming (#1719), and
				// `/callback` is the only place that knows which is which.
				body: JSON.stringify({ provider: "google", callbackURL, errorCallbackURL: callbackURL }),
				redirect: "manual",
			});
		} catch (fetchErr) {
			console.error("[Google OAuth] Service binding fetch error:", fetchErr);
			return fail(503, {
				provider: "google" as const,
				error: "Could not reach auth service. Please try again.",
			});
		}

		// Forward Set-Cookie headers from Heartwood (e.g. oauth_state).
		// Cloudflare Workers' Headers supports getAll() for set-cookie specifically.
		const forwardCookies = () => {
			const cfHeaders = response.headers as unknown as {
				getAll?(name: string): string[];
			};
			const setCookies = cfHeaders.getAll?.("set-cookie") ?? [];
			for (const raw of setCookies) {
				const parsed = parseRawSetCookie(raw);
				if (parsed) {
					cookies.set(parsed.name, parsed.value, parsed.options);
				}
			}
		};

		// Better Auth responds with a redirect → Google OAuth authorization URL.
		// Accept standard redirect statuses (not 304/305/306 which aren't redirects).
		const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
		if (isRedirect) {
			const location = response.headers.get("location");
			if (location) {
				forwardCookies();
				throw redirect(302, location);
			}
		}

		// Better Auth returns 200 JSON when the request uses Content-Type: application/json.
		// The JSON body contains { url, redirect: true } — we follow the URL ourselves.
		if (response.ok) {
			try {
				const body = (await response.json()) as { url?: string; redirect?: boolean };
				if (body.url && body.redirect) {
					forwardCookies();
					throw redirect(302, body.url);
				}
			} catch (err) {
				// Re-throw SvelteKit redirects (thrown by redirect(), not returned)
				if ((err as any)?.status && (err as any)?.location) throw err;
				// JSON parse failed — fall through to error handling
			}
		}

		// Non-redirect response — Heartwood returned an error or unexpected response.
		// Log full details for debugging (visible in Cloudflare real-time logs).
		let responseBody = "";
		try {
			responseBody = await response.text();
		} catch {
			/* ignore read errors */
		}
		console.error(
			"[Google OAuth] Unexpected response from Heartwood:",
			response.status,
			response.headers.get("content-type"),
		);
		console.error("[Google OAuth] Response body:", responseBody.slice(0, 500));

		// Surface more detail in the user-facing error based on the status.
		let userError: string;
		if (response.status >= 500) {
			userError =
				"Google sign-in failed to start — the auth service returned an error. Please try again shortly.";
		} else if (response.status === 429) {
			userError = "Too many sign-in attempts. Please wait a moment and try again.";
		} else {
			userError = "Google sign-in failed to start. Please try again.";
		}

		return fail(500, {
			provider: "google" as const,
			error: userError,
		});
	},
};
