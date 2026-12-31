import { bindings, defineConfig } from "cf/config";
import { localOnly } from "../../scripts/cloudflare/local-only.ts";

export default defineConfig({
	worker: {
		name: "grove-billing",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],

		// API routes must always hit the Worker, never get resolved by the asset
		// layer — the status page's health-check monitor was intermittently seeing
		// 404s on /api/health that never reached SvelteKit's own request handling.
		assets: { runWorkerFirst: ["/api/*"] },

		// Smart Placement — run closer to back-end services (billing-api)
		placement: { mode: "smart" },
		observability: {
			enabled: true,
			logs: { enabled: true, invocationLogs: true },
		},

		env: {
			// Billing API Service Binding (Hono backend — never public)
			BILLING_API: bindings.worker({ worker: "grove-billing-api" }),
			// GroveAuth Service Binding (session validation)
			AUTH: bindings.worker({ worker: "groveauth" }),
			// Pulse Collector Service Binding (product observability)
			PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),

			STRIPE_WEBHOOK_SECRET: bindings.secret(),
			// Optional "true" enables greenhouse mode outside dev
			// Optional: the Worker runs without these (see local-only.ts)
			...localOnly({
				GREENHOUSE_ENABLED: bindings.secret(),
			}),
		},
	},
});
