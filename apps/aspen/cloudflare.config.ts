import { bindings, defineConfig } from "cf/config";
import { localOnly } from "../../scripts/cloudflare/local-only.ts";

// One config serves both deployments: `--mode beta` builds/deploys
// grove-aspen-beta, anything else grove-aspen. Both share the same D1 / KV /
// R2 / DO bindings — see docs/plans/planned/beta-environment-architecture.md.
export default defineConfig((ctx) => {
	const beta = ctx.mode === "beta";

	return {
		worker: {
			name: beta ? "grove-aspen-beta" : "grove-aspen",
			compatibilityDate: "2025-12-01",
			compatibilityFlags: ["nodejs_compat"],

			// Reached only via grove-router's service binding, never the public
			// *.workers.dev URL — that URL bypasses the router's subdomain
			// routing entirely, so anyone hitting it directly with a forged
			// X-Forwarded-Host could impersonate any tenant.
			workersDev: false,

			// Smart Placement — run closer to back-end services (D1, KV, R2, DOs)
			placement: { mode: "smart" },
			observability: {
				enabled: true,
				logs: { enabled: true, invocationLogs: true },
			},

			env: {
				CACHE_TTL_SECONDS: bindings.text("3600"),
				ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
				GROVEAUTH_URL: bindings.text("https://auth.grove.place"),
				// The Clearing (Status Page) — for Sentinel integration
				CLEARING_API_URL: bindings.text("https://status.grove.place"),
				// Turnstile (Shade) — human verification
				TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAACI9p49O_VFDy3WA"),

				// KV namespaces
				CACHE_KV: bindings.kv({ id: "514e91e81cc44d128a82ec6f668303e4" }),
				FLAGS_KV: bindings.kv({ id: "65a600876aa14e9cbec8f8acd7d53b5f" }),

				// R2 buckets
				IMAGES: bindings.r2({ name: "grove-media" }),
				IMAGES_SOURCE: bindings.r2({ name: "autumnsgrove-images" }),
				EXPORTS_BUCKET: bindings.r2({ name: "grove-exports" }),

				// D1 databases
				DB: bindings.d1({
					name: "grove-engine-db",
					id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
				}),
				CURIO_DB: bindings.d1({
					name: "grove-curios-db",
					id: "b03756ad-30d7-427a-9a1b-ec2f6478fcbd",
				}),

				// Workers AI — Petal image moderation (Llama 4 Scout vision)
				AI: bindings.ai(),

				// Service bindings
				AUTH: bindings.worker({ worker: "groveauth" }),
				ZEPHYR: bindings.worker({ worker: "grove-zephyr" }),
				// Lumen — AI inference for the timeline curio (via Lyra)
				LUMEN: bindings.worker({ worker: "grove-lumen" }),
				PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),
				// Export V4 workflow lives in its own worker
				EXPORT: bindings.worker({ worker: "grove-export" }),

				// Durable Objects hosted in grove-durable-objects
				TENANTS: bindings.durableObject({
					worker: "grove-durable-objects",
					exportName: "TenantDO",
				}),
				POST_META: bindings.durableObject({
					worker: "grove-durable-objects",
					exportName: "PostMetaDO",
				}),
				POST_CONTENT: bindings.durableObject({
					worker: "grove-durable-objects",
					exportName: "PostContentDO",
				}),
				SENTINEL: bindings.durableObject({
					worker: "grove-durable-objects",
					exportName: "SentinelDO",
				}),
				THRESHOLD: bindings.durableObject({
					worker: "grove-durable-objects",
					exportName: "ThresholdDO",
				}),
				// FeedDO — the following feed, one per reader (#1548)
				FEED: bindings.durableObject({
					worker: "grove-durable-objects",
					exportName: "FeedDO",
				}),

				// Queues — a published post fans out to each subscriber's FeedDO
				FEED_QUEUE: bindings.queue({ name: "grove-feed-events" }),

				// Observability D1 database (Vista metrics)
				OBS_DB: bindings.d1({
					name: "grove-observability-db",
					id: "59e70f9e-8f9c-4021-96e5-1e130e753766",
				}),

				// Secrets and dashboard-configured values
				ZEPHYR_API_KEY: bindings.secret(),
				OPENROUTER_API_KEY: bindings.secret(),
				LUMEN_API_KEY: bindings.secret(),
				CSRF_SECRET: bindings.secret(),
				INTERNAL_SERVICE_KEY: bindings.secret(),
				WAYFINDER_EMAILS: bindings.secret(),
				RESEND_API_KEY: bindings.secret(),
				TURNSTILE_SECRET_KEY: bindings.secret(),
				GROVEAUTH_CLIENT_SECRET: bindings.secret(),
				GROVE_KEK: bindings.secret(),
				// Optional: the Worker runs without these (see local-only.ts)
				...localOnly({
					ANTHROPIC_API_KEY: bindings.secret(),
					CDN_BASE_URL: bindings.secret(),
					CF_API_TOKEN: bindings.secret(),
					CF_ZONE_ID: bindings.secret(),
					CLEARING_API_KEY: bindings.secret(),
					DEMO_MODE_SECRET: bindings.secret(),
					DEV_AUTH_ENABLED: bindings.secret(),
					GITHUB_TOKEN: bindings.secret(),
					GROVEAUTH_API_URL: bindings.secret(),
					GROVEAUTH_CLIENT_ID: bindings.secret(),
					SESSION_SECRET: bindings.secret(),
					TENANT_DOMAIN: bindings.secret(),
				}),
			},
		},
	};
});
