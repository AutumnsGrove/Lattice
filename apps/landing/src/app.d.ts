/// <reference types="@cloudflare/workers-types" />

declare global {
	// `cloudflare:workers` exports `env: Cloudflare.Env`; adapter-cloudflare 10
	// no longer populates event.platform, so server code reads that instead.
	namespace Cloudflare {
		interface Env extends NonNullable<App.Platform["env"]> {}
	}
	/** Git branch at build time — see vite.config.ts. Local dev only; do not use for anything security-sensitive. */
	const __GIT_BRANCH__: string;

	namespace App {
		interface Locals {
			user: {
				id: string;
				email: string;
				name: string | null;
				is_admin: boolean;
			} | null;
			/** D1 database session for consistent reads within a request */
			dbSession: D1DatabaseSession;
		}

		interface Platform {
			env: {
				[key: string]: unknown;
				DB: D1Database;
				/** Observability D1 database (grove-observability-db) — Vista metrics */
				OBS_DB?: D1Database;
				CDN_BUCKET: R2Bucket;
				CDN_URL: string;
				/** @deprecated Use ZEPHYR_API_KEY instead */
				RESEND_API_KEY?: string;
				/** Zephyr email gateway API key */
				ZEPHYR_API_KEY: string;
				/** Zephyr email gateway URL */
				ZEPHYR_URL?: string;
				/** Zephyr service binding (Worker-to-Worker) */
				ZEPHYR?: Fetcher;
				/** Secret for unsubscribe token generation */
				UNSUBSCRIBE_SECRET?: string;
				/** Personal Wayfinder addresses, comma-separated (secret) */
				WAYFINDER_EMAILS?: string;
				/** GroveAuth Service Binding (Heartwood - fast session validation) */
				AUTH: Fetcher;
				/** Local-dev-only Wayfinder /arbor bypass via ?demo=<secret> — unset in production */
				DEMO_MODE_SECRET?: string;
				/** Optional KV namespace for caching and rate limiting */
				CACHE_KV?: KVNamespace;
				/** Alias for CACHE_KV (rate limiting) */
				CACHE?: KVNamespace;
				/** Turnstile (Shade) - human verification */
				TURNSTILE_SITE_KEY: string;
				TURNSTILE_SECRET_KEY: string;
				GROVEAUTH_URL?: string;
				GROVEAUTH_CLIENT_ID?: string;
				GROVEAUTH_CLIENT_SECRET?: string;
				/** CF Analytics API token for Vista observability collector */
				CF_OBSERVABILITY_TOKEN?: string;
				/** Vista collector service binding (manual collection trigger) */
				VISTA_COLLECTOR?: Fetcher;
				/** Onboarding agent service binding (email sequence scheduling) */
				ONBOARDING?: Fetcher;
			};
			context: {
				waitUntil(promise: Promise<unknown>): void;
			};
			caches: CacheStorage & { default: Cache };
		}
	}
}

export {};
