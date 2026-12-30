/**
 * SvelteKit Type Augmentation — billing.grove.place
 *
 * Platform.env has BILLING_API (billing backend service binding),
 * AUTH (Heartwood session validation), and STRIPE_WEBHOOK_SECRET.
 * No DB binding — this is a billing UI + proxy layer only.
 */

/// <reference types="@sveltejs/kit" />
/// <reference types="@cloudflare/workers-types" />

declare global {
	// `cloudflare:workers` exports `env: Cloudflare.Env`; adapter-cloudflare 10
	// no longer populates event.platform, so server code reads that instead.
	namespace Cloudflare {
		interface Env extends NonNullable<App.Platform["env"]> {}
	}
	namespace App {
		interface Error {
			message: string;
			code?: string;
		}

		interface Locals {
			tenantId?: string;
			userId?: string;
		}

		interface PageData {}

		interface Platform {
			env?: {
				[key: string]: unknown;
				/** Billing API Service Binding (grove-billing-api) */
				BILLING_API: Fetcher;
				/** GroveAuth Service Binding (Heartwood — session validation) */
				AUTH: Fetcher;
				/** Stripe webhook signing secret (belt-and-suspenders verification) */
				STRIPE_WEBHOOK_SECRET: string;
				/** Optional: enables greenhouse mode in non-dev environments (must be "true") */
				GREENHOUSE_ENABLED?: string;
			};
			context?: {
				waitUntil(promise: Promise<unknown>): void;
			};
		}
	}
}

export {};
