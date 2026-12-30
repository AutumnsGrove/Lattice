/// <reference types="@cloudflare/workers-types" />

declare global {
	// `cloudflare:workers` exports `env: Cloudflare.Env`; adapter-cloudflare 10
	// no longer populates event.platform, so server code reads that instead.
	namespace Cloudflare {
		interface Env extends NonNullable<App.Platform["env"]> {}
	}
	namespace App {
		interface Locals {
			/** D1 database session for consistent reads within a request */
			dbSession: D1DatabaseSession;
		}

		interface Platform {
			env: {
				[key: string]: unknown;
				DB: D1Database;
				BACKUPS_DB: D1Database;
				/** KV namespace for monitor consecutive failure tracking */
				MONITOR_KV: KVNamespace;
				/** Workers Static Assets binding */
				ASSETS: Fetcher;
				CDN_URL?: string;
				/** API key for Sentinel to report status updates */
				SENTINEL_API_KEY?: string;
				/** Zephyr email gateway API key */
				ZEPHYR_API_KEY?: string;
				/** Email address for alert notifications */
				ALERT_EMAIL?: string;
				/** Zephyr email gateway URL */
				ZEPHYR_URL?: string;
				/** Service bindings used by the health monitor (see monitor/config.ts) */
				ASPEN?: Fetcher;
				BILLING?: Fetcher;
			};
			context: {
				waitUntil(promise: Promise<unknown>): void;
			};
			caches: CacheStorage & { default: Cache };
		}
	}
}

export {};
