/**
 * Plant Onboarding Error System
 *
 * Structured error codes for the Plant onboarding flow.
 * Uses the shared GroveErrorDef type from the Grove error system.
 *
 * Format: PLANT-XXX
 * Ranges:
 *   001-019  Service & binding errors
 *   020-039  Session & auth errors
 *   040-059  Database & onboarding errors
 *   060-079  Reserved (webhook errors moved to billing-api)
 *   080-099  Internal / catch-all errors
 */

import type { ErrorCategory as _ErrorCategory, GroveErrorDef } from "@autumnsgrove/lattice/errors";
import { logGroveError, buildErrorUrl } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

// =============================================================================
// BACKWARD-COMPATIBLE TYPE ALIASES
// =============================================================================

export type ErrorCategory = _ErrorCategory;

/** @deprecated Use GroveErrorDef from '@autumnsgrove/lattice/errors' */
export type PlantErrorDef = GroveErrorDef;

// =============================================================================
// ERROR DEFINITIONS
// =============================================================================

export const PLANT_ERRORS = {
	// ─────────────────────────────────────────────────────────────────────────
	// Service & Binding Errors (001-019)
	// ─────────────────────────────────────────────────────────────────────────

	DB_UNAVAILABLE: {
		code: "PLANT-001",
		category: "bug" as const,
		userMessage: "Service temporarily unavailable. Please try again in a moment.",
		adminMessage:
			"D1 database binding (cloudflareEnv.DB) is not available. Configure in Cloudflare Dashboard > Pages > grove-plant > Settings > Database bindings. See https://developers.cloudflare.com/pages/platform/functions/#databases",
	},

	AUTH_BINDING_MISSING: {
		code: "PLANT-002",
		category: "bug" as const,
		userMessage: "Service temporarily unavailable. Please try again in a moment.",
		adminMessage: "AUTH service binding (cloudflareEnv.AUTH) is not available.",
	},

	KV_BINDING_MISSING: {
		code: "PLANT-004",
		category: "bug" as const,
		userMessage: "Service temporarily unavailable. Please try again in a moment.",
		adminMessage:
			"KV binding (cloudflareEnv.KV) is not available. Configure in Cloudflare Dashboard > Pages > grove-plant > Settings > KV namespace bindings.",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Session & Auth Errors (020-039)
	// ─────────────────────────────────────────────────────────────────────────

	SESSION_FETCH_FAILED: {
		code: "PLANT-020",
		category: "user" as const,
		userMessage: "We couldn't verify your sign-in. Please try again.",
		adminMessage: "GET /api/auth/get-session returned non-200 status.",
	},

	NO_SESSION_DATA: {
		code: "PLANT-021",
		category: "user" as const,
		userMessage: "Your sign-in session wasn't found. Please try again.",
		adminMessage: "get-session returned 200 but response has no session or user data.",
	},

	OAUTH_ACCESS_DENIED: {
		code: "PLANT-023",
		category: "user" as const,
		userMessage: "You cancelled the sign-in. Try again when you're ready.",
		adminMessage: "User denied OAuth consent or cancelled the sign-in flow.",
	},

	OAUTH_PROVIDER_ERROR: {
		code: "PLANT-024",
		category: "bug" as const,
		userMessage: "The sign-in provider ran into trouble. Please try again.",
		adminMessage: "OAuth provider returned an error during authentication.",
	},

	NO_SESSION_COOKIE: {
		code: "PLANT-025",
		category: "user" as const,
		userMessage: "Your session wasn't created. Please try signing in again.",
		adminMessage:
			"No Better Auth session cookie found after OAuth callback. May indicate cookie blocking or cross-site restrictions.",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Database & Onboarding Errors (040-059)
	// ─────────────────────────────────────────────────────────────────────────

	ONBOARDING_QUERY_FAILED: {
		code: "PLANT-040",
		category: "bug" as const,
		userMessage: "Something went wrong setting up your account. Please try again.",
		adminMessage: "SELECT from user_onboarding failed. Table may not exist or query error.",
	},

	ONBOARDING_INSERT_FAILED: {
		code: "PLANT-041",
		category: "bug" as const,
		userMessage: "Something went wrong creating your account. Please try again.",
		adminMessage:
			"INSERT into user_onboarding failed. Possible constraint violation or missing column.",
	},

	ONBOARDING_UPDATE_FAILED: {
		code: "PLANT-042",
		category: "bug" as const,
		userMessage: "Something went wrong updating your account. Please try again.",
		adminMessage: "UPDATE user_onboarding failed.",
	},

	TENANT_QUERY_FAILED: {
		code: "PLANT-043",
		category: "bug" as const,
		userMessage: "Something went wrong finding your blog. Please try again.",
		adminMessage: "SELECT from tenants table failed.",
	},

	COOKIE_ERROR: {
		code: "PLANT-044",
		category: "bug" as const,
		userMessage: "We had trouble saving your session. Please try again.",
		adminMessage: "Failed to set cookies (onboarding_id or access_token).",
	},

	INVALID_EMAIL_FORMAT: {
		code: "PLANT-045",
		category: "user" as const,
		userMessage: "That email address doesn't look right. Please double-check.",
		adminMessage: "Email format validation failed in normalizeEmail().",
	},

	SIGNUP_IDENTITY_BLOCKED: {
		code: "PLANT-046",
		category: "user" as const,
		// Mirrors Heartwood's copy on purpose: naming the domain or the reason
		// tells the operator exactly what to rotate next.
		userMessage:
			"We're not able to create an account with this email address. If you think that's a mistake, write to hello@grove.place.",
		adminMessage: "Tenant creation rejected: identity matched a signup_blocks entry.",
	},

	TURNSTILE_NOT_CONFIGURED: {
		code: "PLANT-048",
		category: "admin" as const,
		userMessage: "Verification isn't available right now. Please try again in a moment.",
		adminMessage:
			"TURNSTILE_SECRET_KEY is missing outside the dev stack, so signup verification cannot run.",
	},

	SIGNUP_BLOCK_CHECK_FAILED: {
		code: "PLANT-047",
		category: "admin" as const,
		userMessage: "",
		adminMessage:
			"signup_blocks could not be read during tenant creation; the signup was allowed. The deny list is not protecting anyone — check the table and the D1 binding.",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Internal Errors (080-099)
	// ─────────────────────────────────────────────────────────────────────────

	INTERNAL_ERROR: {
		code: "PLANT-080",
		category: "bug" as const,
		userMessage: "An unexpected error occurred. Please try again.",
		adminMessage: "Unhandled error in Plant callback handler.",
	},
} as const satisfies Record<string, PlantErrorDef>;

export type PlantErrorKey = keyof typeof PLANT_ERRORS;

// =============================================================================
// HELPERS (thin wrappers around shared Grove error helpers)
// =============================================================================

/**
 * Log a Plant error with structured context.
 * Thin wrapper around the shared logGroveError helper.
 */
export function logPlantError(
	error: PlantErrorDef,
	context: {
		path?: string;
		userId?: string;
		detail?: string;
		cause?: unknown;
	} = {},
): void {
	logGroveError("Plant", error, context);
}

/**
 * Build a redirect URL with structured error params.
 * Thin wrapper around the shared buildErrorUrl helper.
 *
 * The resulting URL includes:
 * - `error`      — safe user-facing message
 * - `error_code` — structured code for debugging (e.g. PLANT-040)
 */
export function buildPlantErrorUrl(
	error: PlantErrorDef,
	baseUrl = "/",
	extra?: Record<string, string>,
): string {
	return buildErrorUrl(error, baseUrl, extra);
}
