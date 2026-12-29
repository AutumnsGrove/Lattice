/// <reference types="@cloudflare/workers-types" />

// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces

declare global {
	// `cloudflare:workers` exports `env: Cloudflare.Env`; adapter-cloudflare 10
	// no longer populates event.platform, so server code reads that instead.
	namespace Cloudflare {
		interface Env extends NonNullable<App.Platform["env"]> {}
	}
	/** Git branch at build time — see vite.config.ts. Local dev only; do not use for anything security-sensitive. */
	const __GIT_BRANCH__: string;

	namespace App {
		interface Error {
			message: string;
			/** Structured error code (e.g. GROVE-API-040, HW-AUTH-001) */
			code?: string;
			/** Error category: user (retry), admin (config), bug (investigate) */
			category?: string;
		}

		interface Locals {
			/** Authenticated user from Heartwood OAuth */
			user: {
				/** User ID from Heartwood (sub claim) */
				id: string;
				/** User's email address */
				email: string;
				/** User's display name */
				name?: string;
				/** Profile picture URL */
				picture?: string;
				/** Auth provider (google) */
				provider?: string;
				/** Whether user has admin privileges */
				isAdmin?: boolean;
				/** User preferences from Heartwood (cross-domain persistent) */
				preferences?: {
					theme: string | null;
					groveMode: boolean | null;
					season: string | null;
				};
			} | null;

			/** Routing context based on subdomain */
			context: AppContext;

			/** Tenant ID if context.type === 'tenant' */
			tenantId?: string;

			/** CSRF token for form protection */
			csrfToken?: string;

			/** Origin for CSRF validation */
			origin?: string;

			/** True when request is from an internal service binding */
			isInternalService?: boolean;

			/** True when the request came in via the beta.<tenant>.grove.place prefix */
			isBeta?: boolean;

			/** True when the request proved the DEMO_MODE_SECRET (query param or cookie) — off by default, never true in production */
			isDemoMode?: boolean;
		}

		// interface PageData {}
		// interface PageState {}

		interface Platform {
			env: {
				[key: string]: unknown;
				/** Main D1 database (grove-engine-db) for tenants, users, content */
				DB: D1Database;

				/** Observability D1 database (grove-observability-db) — Vista metrics */
				OBS_DB?: D1Database;

				/** Curio widget D1 database (grove-curios-db) — all curio tables */
				CURIO_DB?: D1Database;

				/** KV Namespace for caching */
				CACHE_KV: KVNamespace;

				/**
				 * Feed queue — a published post fans out to each subscriber's FeedDO
				 * (#1548). Optional so a local stack without the queue still boots.
				 */
				FEED_QUEUE?: Queue;

				/** R2 Bucket for images and media */
				IMAGES: R2Bucket;

				/** R2 Bucket for temporary export zip files (grove-exports, 7-day TTL) */
				EXPORTS_BUCKET?: R2Bucket;

				/** R2 Bucket - source for image migration (e.g., autumnsgrove-images) */
				IMAGES_SOURCE?: R2Bucket;

				/** GroveAuth Service Binding (Heartwood - fast session validation) */
				AUTH: Fetcher;

				/** TenantDO - Per-tenant Durable Object for config, drafts, analytics */
				TENANTS: DurableObjectNamespace;

				/** FeedDO - this reader's following feed (#1548) */
				FEED?: DurableObjectNamespace;

				/** PostMetaDO - Per-post reactions, views, real-time presence */
				POST_META: DurableObjectNamespace;

				/** PostContentDO - Per-post content caching */
				POST_CONTENT: DurableObjectNamespace;

				/** SentinelDO - Stress test coordination (long-running tests, WebSocket updates) */
				SENTINEL: DurableObjectNamespace;

				/** ThresholdDO - Per-identifier rate limiting (Loom pattern) */
				THRESHOLD?: DurableObjectNamespace;

				// Secrets
				GITHUB_TOKEN?: string;
				ANTHROPIC_API_KEY?: string;
				SESSION_SECRET?: string; // @deprecated — legacy auth, no longer used
				RESEND_API_KEY?: string; // @deprecated - use ZEPHYR_API_KEY
				/** Zephyr email gateway API key */
				ZEPHYR_API_KEY?: string;
				/** Zephyr email gateway URL */
				ZEPHYR_URL?: string;
				/** Personal Wayfinder addresses, comma-separated (secret) */
				WAYFINDER_EMAILS?: string;

				// Cloudflare API for CDN cache purging
				/** Cloudflare API token with zone:cache_purge permission */
				CF_API_TOKEN?: string;
				/** Cloudflare zone ID for grove.place */
				CF_ZONE_ID?: string;
				/** Tenant domain override for cache purging (defaults to {tenantId}.grove.place) */
				TENANT_DOMAIN?: string;

				// Workers AI binding (for Lumen/Petal image moderation)
				AI?: Ai;

				// Lumen AI Gateway (unified AI inference)
				OPENROUTER_API_KEY?: string;

				/** Lumen service binding - the timeline recipe's model slot posts here */
				LUMEN?: Fetcher;

				/**
				 * Export — the grove-export worker, which owns the Export V4 workflow.
				 * A service binding, not a Durable Object: a WorkflowEntrypoint class cannot
				 * be exported from the SvelteKit entry point. aspen verifies the session and
				 * tenant, then asks the worker to start, report on, or cancel a job.
				 */
				EXPORT?: Fetcher;

				/** The caller key Lumen accepts (X-API-Key), never a provider's key */
				LUMEN_API_KEY?: string;

				// The Clearing (Status Page) API
				CLEARING_API_URL?: string;
				CLEARING_API_KEY?: string;

				// GroveAuth (Heartwood OAuth)
				GROVEAUTH_URL?: string;
				GROVEAUTH_API_URL?: string;
				GROVEAUTH_CLIENT_ID?: string;
				GROVEAUTH_CLIENT_SECRET?: string;

				// Cloudflare Turnstile (bot protection)
				TURNSTILE_SECRET_KEY?: string;
				TURNSTILE_SITE_KEY?: string;

				// CDN Configuration
				/** Base URL for CDN (defaults to https://cdn.grove.place) */
				CDN_BASE_URL?: string;

				// Envelope Encryption - Key Encryption Key
				/** KEK for envelope encryption (64 hex chars, set via wrangler secret put) */
				GROVE_KEK?: string;

				/** CSRF HMAC secret for session-bound tokens (set via wrangler secret put) */
				CSRF_SECRET?: string;

				/** Demo mode secret for arbor panel screenshots (set via wrangler secret put) */
				DEMO_MODE_SECRET?: string;

				/** Internal service key for worker-to-worker auth */
				INTERNAL_SERVICE_KEY?: string;

				/** Dev-only: enables simulated auth for local visual testing (never set in prod) */
				DEV_AUTH_ENABLED?: string;
			};
			context: {
				waitUntil(promise: Promise<unknown>): void;
			};
			caches: CacheStorage & { default: Cache };
		}
	}
}

/**
 * Application context determined by subdomain routing.
 * Set in hooks.server.ts based on hostname.
 */
type AppContext =
	| { type: "landing" }
	| { type: "app"; app: string; routePrefix: string }
	| { type: "tenant"; tenant: TenantInfo }
	| { type: "not_found"; subdomain: string }
	/**
	 * A grove whose row exists but is switched off (`tenants.active = 0`).
	 *
	 * Carries the subdomain and nothing else — no theme, no config, no owner
	 * detail. The distinction from `not_found` exists so the owner is not told
	 * their garden never existed (#1720); the strict `active = 1` lookups that
	 * keep a suspended site from serving are untouched (#1677).
	 */
	| { type: "suspended"; subdomain: string };

/**
 * Tenant information from the database.
 * Available when context.type === 'tenant'.
 */
interface TenantInfo {
	/** Tenant UUID */
	id: string;
	/** Subdomain (e.g., "autumn", "mom") */
	subdomain: string;
	/** Display name for the blog */
	name: string;
	/** Theme identifier or null for default */
	theme: string | null;
	/** Owner's email address */
	ownerId: string;
	/** Subscription tier (free, seedling, sapling, oak, evergreen) */
	plan: string;
	/** `tenants.created_at` in unix seconds — drives the link/noindex policy (#1682). */
	createdAt?: number;
}

export { AppContext, TenantInfo };
