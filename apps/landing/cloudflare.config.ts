import { bindings, defineConfig, triggers } from "cf/config";
import { localOnly } from "../../scripts/cloudflare/local-only.ts";

export default defineConfig({
	worker: {
		name: "grove-landing",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],

		// Custom domain — grove.place root (wildcard *.grove.place is on grove-router)
		triggers: [triggers.fetch({ pattern: "grove.place/*", zone: "grove.place" })],

		// Smart Placement — run closer to back-end services (D1, KV, R2, Zephyr)
		placement: { mode: "smart" },
		observability: {
			enabled: true,
			logs: { enabled: true, invocationLogs: true },
		},

		env: {
			CDN_URL: bindings.text("https://cdn.grove.place"),
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			// Turnstile (Shade) — human verification
			TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAACI9p49O_VFDy3WA"),

			// D1 databases
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			OBS_DB: bindings.d1({
				name: "grove-observability-db",
				id: "59e70f9e-8f9c-4021-96e5-1e130e753766",
			}),
			CURIO_DB: bindings.d1({
				name: "grove-curios-db",
				id: "b03756ad-30d7-427a-9a1b-ec2f6478fcbd",
			}),

			// Service bindings
			AUTH: bindings.worker({ worker: "groveauth" }),
			ZEPHYR: bindings.worker({ worker: "grove-zephyr" }),
			VISTA_COLLECTOR: bindings.worker({ worker: "grove-vista-collector" }),
			ONBOARDING: bindings.worker({ worker: "grove-onboarding" }),
			PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),

			// R2 storage
			CDN_BUCKET: bindings.r2({ name: "grove-cdn" }),

			// KV for rate limiting and caching (shared with engine)
			CACHE: bindings.kv({ id: "514e91e81cc44d128a82ec6f668303e4" }),
			// KV alias used by greenhouse admin / engine conventions
			CACHE_KV: bindings.kv({ id: "514e91e81cc44d128a82ec6f668303e4" }),

			// Secrets / dashboard-configured values
			WAYFINDER_EMAILS: bindings.secret(),
			CF_OBSERVABILITY_TOKEN: bindings.secret(),
			ZEPHYR_API_KEY: bindings.secret(),
			TURNSTILE_SECRET_KEY: bindings.secret(),
			UNSUBSCRIBE_SECRET: bindings.secret(),
			GROVEAUTH_CLIENT_SECRET: bindings.secret(),
			// Optional: the Worker runs without these (see local-only.ts)
			...localOnly({
				DEMO_MODE_SECRET: bindings.secret(),
				GROVEAUTH_CLIENT_ID: bindings.secret(),
				GROVEAUTH_URL: bindings.secret(),
				RESEND_API_KEY: bindings.secret(),
			}),
		},
	},
});
