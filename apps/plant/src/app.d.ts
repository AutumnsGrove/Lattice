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
			user?: {
				id: string;
				groveauthId: string;
				email: string;
				displayName?: string;
				username?: string;
			};
			onboarding?: {
				id: string;
				step: "auth" | "profile" | "plans" | "checkout" | "success" | "tour";
				profileCompleted: boolean;
				planSelected?: string;
				paymentCompleted: boolean;
				tenantCreated: boolean;
			};
		}

		interface PageData {}

		interface Platform {
			env?: {
				[key: string]: unknown;
				DB: D1Database;
				/** Cloudflare KV namespace for rate limiting */
				KV: KVNamespace;
				/** GroveAuth Service Binding (Heartwood - fast session validation) */
				AUTH: Fetcher;
				GROVEAUTH_URL: string;
				GROVEAUTH_CLIENT_ID: string;
				GROVEAUTH_CLIENT_SECRET: string;

				/** @deprecated Use ZEPHYR_API_KEY instead */
				RESEND_API_KEY?: string;
				/** Zephyr email gateway API key */
				ZEPHYR_API_KEY: string;
				/** Zephyr email gateway URL */
				ZEPHYR_URL?: string;
				/** Optional: Base URL for redirects (e.g., https://plant.grove.place) */
				PUBLIC_APP_URL?: string;
				/** Local-dev-only Google sign-in bypass secret — unset (and inert) in production. See src/routes/auth/demo/+server.ts */
				DEMO_MODE_SECRET?: string;
			};
			context?: {
				waitUntil(promise: Promise<unknown>): void;
			};
		}
	}
}

export {};
