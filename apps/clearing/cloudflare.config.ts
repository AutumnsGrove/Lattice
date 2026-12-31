import { bindings, defineConfig, triggers } from "cf/config";
import { localOnly } from "../../scripts/cloudflare/local-only.ts";

export default defineConfig({
	worker: {
		name: "grove-clearing",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],

		// Smart Placement — run closer to D1 database for lower latency
		placement: { mode: "smart" },

		triggers: [
			// Every 5 minutes: health checks for all components
			triggers.scheduled({ schedule: "*/5 * * * *" }),
			// Daily at midnight UTC: daily history aggregation
			triggers.scheduled({ schedule: "0 0 * * *" }),
		],

		env: {
			CDN_URL: bindings.text("http://localhost:5173/cdn"),
			ALERT_EMAIL: bindings.text("alerts@grove.place"),
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),

			// D1 Database binding (shared with Grove Engine)
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			// Backups database (for Data Protection section)
			BACKUPS_DB: bindings.d1({
				name: "grove-backups-db",
				id: "4ad25abc-f972-4159-ac81-578806709275",
			}),

			// KV Namespace — consecutive failure tracking for monitor
			MONITOR_KV: bindings.kv({ id: "82d6537525d345f1981924bfd082248f" }),

			// Pulse Collector Service Binding (product observability)
			PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),
			// Health check targets — reached through bindings, never public hostnames
			ASPEN: bindings.worker({ worker: "grove-aspen" }),
			BILLING: bindings.worker({ worker: "grove-billing" }),

			ZEPHYR_API_KEY: bindings.secret(),
			// Optional: the Worker runs without these (see local-only.ts)
			...localOnly({
				SENTINEL_API_KEY: bindings.secret(),
			}),
		},
	},
});
