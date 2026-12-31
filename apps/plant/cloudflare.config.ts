import { bindings, defineConfig, triggers } from "cf/config";
import { localOnly } from "../../scripts/cloudflare/local-only.ts";

export default defineConfig({
	worker: {
		name: "grove-plant",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],

		triggers: [triggers.fetch({ pattern: "plant.grove.place/*", zone: "grove.place" })],

		// Smart Placement — run closer to back-end services (D1) for lower latency
		placement: { mode: "smart" },
		observability: {
			enabled: true,
			logs: { enabled: true, invocationLogs: true },
		},

		env: {
			// Turnstile (Shade) — human verification
			TURNSTILE_SITE_KEY: bindings.text("0x4AAAAAACI9p49O_VFDy3WA"),
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			// GroveAuth (Heartwood) — public OAuth client config
			GROVEAUTH_URL: bindings.text("https://login.grove.place"),
			GROVEAUTH_CLIENT_ID: bindings.text("grove-plant"),
			// Signup gate — set to "true" to allow new wanderer registration
			SIGNUPS_ENABLED: bindings.text("true"),

			// D1 Database binding (same as landing/engine — shared database)
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),

			// GroveAuth Service Binding (Heartwood — fast session validation)
			AUTH: bindings.worker({ worker: "groveauth" }),
			// Zephyr Service Binding (email gateway — direct internal routing)
			ZEPHYR: bindings.worker({ worker: "grove-zephyr" }),
			// Pulse Collector Service Binding (product observability)
			PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),

			// KV Namespace — rate limiting
			KV: bindings.kv({ id: "3d3c7bcadf2a49d2ab46aa507d437f2f" }),

			GROVEAUTH_CLIENT_SECRET: bindings.secret(),
			RESEND_API_KEY: bindings.secret(),
			TURNSTILE_SECRET_KEY: bindings.secret(),
			ZEPHYR_API_KEY: bindings.secret(),
			// Optional: the Worker runs without these (see local-only.ts)
			...localOnly({
				DEMO_MODE_SECRET: bindings.secret(),
				PUBLIC_APP_URL: bindings.secret(),
			}),
		},
	},
});
