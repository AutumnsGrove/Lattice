import { bindings, defineConfig } from "cf/config";
import { localOnly } from "../../scripts/cloudflare/local-only.ts";

export default defineConfig({
	worker: {
		name: "grove-domains",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		env: {
			SITE_NAME: bindings.text("Forage"),
			SITE_URL: bindings.text("http://localhost:5174"),
			GROVEAUTH_URL: bindings.text("https://login.grove.place"),

			// D1 Database binding (shared with main platform)
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),

			// GroveAuth Service Binding (Heartwood — fast session validation)
			AUTH: bindings.worker({ worker: "groveauth" }),
			// Pulse Collector Service Binding (product observability)
			PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),

			// Dashboard secrets / .dev.vars
			WAYFINDER_EMAILS: bindings.secret(),
			DOMAIN_WORKER_URL: bindings.secret(),
			GROVEAUTH_CLIENT_ID: bindings.secret(),
			GROVEAUTH_CLIENT_SECRET: bindings.secret(),
			// Optional: the Worker runs without these (see local-only.ts)
			...localOnly({
				ANTHROPIC_API_KEY: bindings.secret(),
				GROVEAUTH_REDIRECT_URI: bindings.secret(),
				RESEND_API_KEY: bindings.secret(),
			}),
		},
	},
});
