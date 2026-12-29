/**
 * API: Select Plan
 *
 * POST /api/select-plan
 *
 * JSON API endpoint for plan selection during onboarding.
 * Mirrors the form action from /plans but returns JSON for client-side navigation.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { transformAllTiers, type PricingTier } from "@autumnsgrove/lattice/platform/pricing";
import { type TierKey, isValidTier } from "@autumnsgrove/lattice/platform/config";
import { PLANT_ERRORS, logPlantError } from "#lib/errors.js";
import { emitPulseEvent } from "@autumnsgrove/lattice/pulse";
import { createTenant, getTenantForOnboarding, SignupBlockedError } from "#lib/server/tenant.js";
import { shouldSkipCheckout } from "#lib/server/onboarding-helper.js";
import { isHumanVerified, turnstileEnv } from "#lib/server/human-check.js";
import { CloudflareDatabase } from "@autumnsgrove/infra/cloudflare";
import { env as cloudflareEnv } from "cloudflare:workers";

// Valid billing cycles for database storage
const VALID_BILLING_CYCLES = ["monthly", "yearly"] as const;
type BillingCycle = (typeof VALID_BILLING_CYCLES)[number];

// Transform all tiers including wanderer
const tiers = transformAllTiers();

function isValidPlanId(id: string): id is TierKey {
	return isValidTier(id);
}

function isPlanAvailable(id: string): boolean {
	const tier = tiers.find((t: PricingTier) => t.key === id);
	return tier?.status === "available";
}

function getTierByKey(id: string): PricingTier | undefined {
	return tiers.find((t: PricingTier) => t.key === id);
}

export const POST: RequestHandler = async ({ request, cookies, platform, url }) => {
	// Defence in depth for #1678: even with a valid onboarding_id, no tenant until
	// the challenge is solved. The profile gate is the first line.
	const verified = await isHumanVerified(
		cookies,
		turnstileEnv(platform).TURNSTILE_SECRET_KEY,
		url.origin,
	);
	if (!verified) {
		return json({ error: "Please complete the quick check first." }, { status: 403 });
	}

	let body: {
		plan?: string;
		billingCycle?: string;
	};

	try {
		body = await request.json();
	} catch {
		return json({ error: "Invalid request" }, { status: 400 });
	}

	const plan = body.plan?.trim();
	const billingCycle = body.billingCycle || "monthly";

	// Validate plan
	if (!plan || !isValidPlanId(plan)) {
		return json({ error: "Please select a valid plan" }, { status: 400 });
	}

	// Check plan availability
	if (!isPlanAvailable(plan)) {
		const selectedTier = getTierByKey(plan);
		const statusMessage =
			selectedTier?.status === "coming_soon"
				? "This plan is coming soon and not yet available."
				: "This plan is not currently available.";
		return json({ error: statusMessage }, { status: 400 });
	}

	if (!VALID_BILLING_CYCLES.includes(billingCycle as BillingCycle)) {
		return json({ error: "Invalid billing cycle" }, { status: 400 });
	}

	// Get onboarding ID from cookie
	const onboardingId = cookies.get("onboarding_id");
	if (!onboardingId) {
		logPlantError(PLANT_ERRORS.COOKIE_ERROR, {
			path: "/api/select-plan",
			detail: "Missing onboarding_id cookie",
		});
		return json({ error: "Session expired. Please sign in again." }, { status: 401 });
	}

	const rawDb = cloudflareEnv.DB;
	if (!rawDb) {
		logPlantError(PLANT_ERRORS.DB_UNAVAILABLE, { path: "/api/select-plan" });
		return json({ error: "Service temporarily unavailable" }, { status: 503 });
	}
	const db = new CloudflareDatabase(rawDb);

	// Validate onboarding steps are complete before allowing plan selection
	try {
		const onboarding = await db
			.prepare(
				`SELECT profile_completed_at, email_verified, auth_completed_at
         FROM user_onboarding WHERE id = ?`,
			)
			.bind(onboardingId)
			.first<{
				profile_completed_at: number | null;
				email_verified: number | null;
				auth_completed_at: number | null;
			}>();

		if (!onboarding) {
			return json(
				{ error: "Onboarding session not found. Please sign in again." },
				{ status: 404 },
			);
		}

		if (!onboarding.profile_completed_at) {
			return json(
				{ error: "Please complete your profile before selecting a plan." },
				{ status: 400 },
			);
		}

		// Email is verified if the flag is set OR if the user completed auth
		// (OAuth inherently verifies email ownership)
		if (!onboarding.email_verified && !onboarding.auth_completed_at) {
			return json({ error: "Please verify your email before selecting a plan." }, { status: 400 });
		}
	} catch (err) {
		logPlantError(PLANT_ERRORS.DB_UNAVAILABLE, {
			path: "/api/select-plan",
			detail: "Failed to validate onboarding status",
			cause: err,
		});
		return json(
			{ error: "Unable to validate onboarding status. Please try again." },
			{ status: 500 },
		);
	}

	// Update onboarding record with selected plan
	try {
		await db
			.prepare(
				`UPDATE user_onboarding
         SET plan_selected = ?,
             plan_billing_cycle = ?,
             plan_selected_at = unixepoch(),
             updated_at = unixepoch()
         WHERE id = ?`,
			)
			.bind(plan, billingCycle, onboardingId)
			.run();
	} catch (err) {
		logPlantError(PLANT_ERRORS.ONBOARDING_UPDATE_FAILED, {
			path: "/api/select-plan",
			detail: `UPDATE user_onboarding plan for id=${onboardingId}`,
			cause: err,
		});
		return json({ error: "Unable to save selection. Please try again." }, { status: 500 });
	}

	emitPulseEvent("signup.plan_selected", {
		app: "plant",
		route: "/api/select-plan",
		metadata: { onboarding_id: onboardingId, plan, billing_cycle: billingCycle },
	});

	console.log(
		`[Select Plan API] Saved plan=${plan} cycle=${billingCycle} for ${onboardingId.slice(0, 8)}...`,
	);

	// Wanderer plan skips checkout — create tenant directly
	if (shouldSkipCheckout(plan)) {
		try {
			await db
				.prepare(
					`UPDATE user_onboarding
           SET payment_completed_at = unixepoch(),
               updated_at = unixepoch()
           WHERE id = ?`,
				)
				.bind(onboardingId)
				.run();
		} catch (err) {
			logPlantError(PLANT_ERRORS.ONBOARDING_UPDATE_FAILED, {
				path: "/api/select-plan",
				detail: `UPDATE payment_completed_at for id=${onboardingId}`,
				cause: err,
			});
			return json({ error: "Unable to complete signup. Please try again." }, { status: 500 });
		}

		try {
			// Check for existing tenant (idempotency)
			const existing = await getTenantForOnboarding(db, onboardingId);
			if (!existing) {
				const onboarding = await db
					.prepare(
						`SELECT username, display_name, email, favorite_color
             FROM user_onboarding WHERE id = ?`,
					)
					.bind(onboardingId)
					.first<{
						username: string;
						display_name: string;
						email: string;
						favorite_color: string | null;
					}>();

				if (!onboarding) {
					return json({ error: "Onboarding session not found." }, { status: 404 });
				}

				// Create the tenant immediately (no webhook needed)
				await createTenant(db, {
					onboardingId,
					username: onboarding.username,
					displayName: onboarding.display_name,
					email: onboarding.email,
					plan: "wanderer",
					favoriteColor: onboarding.favorite_color,
				});

				console.log(`[Select Plan API] Created wanderer tier tenant for ${onboarding.username}`);
			}
		} catch (err) {
			// A blocked identity is a decision, not a failure — answer 403 with the
			// real copy instead of collapsing into the generic "try again" 500.
			if (err instanceof SignupBlockedError) {
				return json({ error: PLANT_ERRORS.SIGNUP_IDENTITY_BLOCKED.userMessage }, { status: 403 });
			}

			logPlantError(PLANT_ERRORS.ONBOARDING_UPDATE_FAILED, {
				path: "/api/select-plan",
				detail: `Free plan tenant creation for id=${onboardingId}`,
				cause: err,
			});
			return json({ error: "Unable to complete signup. Please try again." }, { status: 500 });
		}

		emitPulseEvent("signup.checkout_complete", {
			app: "plant",
			route: "/api/select-plan",
			metadata: { onboarding_id: onboardingId, plan: "wanderer", free: true },
		});

		return json({ success: true, redirect: "/success" });
	}

	return json({ success: true, redirect: "/checkout" });
};
