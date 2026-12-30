import { bindings, defineConfig } from "cf/config";

// Local-dev bindings for the engine package (the production deployment is
// apps/aspen). Mirrors the old libs/engine/wrangler.toml.
export default defineConfig({
	worker: {
		name: "grove-lattice",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],

		env: {
			CACHE_TTL_SECONDS: bindings.text("3600"),
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			GROVEAUTH_URL: bindings.text("https://auth.grove.place"),
			CLEARING_API_URL: bindings.text("https://status.grove.place"),
			TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAACI9p49O_VFDy3WA"),

			CACHE_KV: bindings.kv({ id: "514e91e81cc44d128a82ec6f668303e4" }),
			FLAGS_KV: bindings.kv({ id: "65a600876aa14e9cbec8f8acd7d53b5f" }),

			IMAGES: bindings.r2({ name: "grove-media" }),
			IMAGES_SOURCE: bindings.r2({ name: "autumnsgrove-images" }),
			EXPORTS_BUCKET: bindings.r2({ name: "grove-exports" }),

			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			CURIO_DB: bindings.d1({
				name: "grove-curios-db",
				id: "b03756ad-30d7-427a-9a1b-ec2f6478fcbd",
			}),

			AI: bindings.ai(),

			AUTH: bindings.worker({ worker: "groveauth" }),
			ZEPHYR: bindings.worker({ worker: "grove-zephyr" }),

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
			EXPORTS: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "ExportDO",
			}),
			THRESHOLD: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "ThresholdDO",
			}),

			SESSION_SECRET: bindings.secret(),
			WAYFINDER_EMAILS: bindings.secret(),
			RESEND_API_KEY: bindings.secret(),
			TURNSTILE_SECRET_KEY: bindings.secret(),
			GROVEAUTH_CLIENT_ID: bindings.secret(),
			GROVEAUTH_CLIENT_SECRET: bindings.secret(),
			GROVE_KEK: bindings.secret(),
		},
	},
});
