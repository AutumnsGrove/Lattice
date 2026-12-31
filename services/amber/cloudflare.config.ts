import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "amber-worker",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		// amber-worker is reachable both at amber-api.grove.place and its
		// workers.dev URL (service callers bind AUTH over the service binding).
		workersDev: true,
		triggers: [
			triggers.fetch({
				pattern: "amber-api.grove.place/*",
				zone: "grove.place",
			}),
			triggers.scheduled({ schedule: "*/5 * * * *" }),
			triggers.scheduled({ schedule: "0 3 * * *" }),
		],
		observability: {
			logs: {
				enabled: true,
				headSamplingRate: 1,
				invocationLogs: true,
			},
		},
		env: {
			ALLOWED_ORIGINS: bindings.text("https://amber.grove.place"),
			DB: bindings.d1({
				name: "amber",
				id: "f688021b-a986-495a-94bb-352354768a22",
			}),
			R2_BUCKET: bindings.r2({
				name: "grove-storage",
			}),
			AUTH: bindings.worker({
				worker: "groveauth",
			}),
			EXPORT_JOBS: bindings.durableObject({
				worker: "amber-worker",
				exportName: "ExportJobV2",
			}),
		},
		// Both namespaces are live in the account: ExportJob is the original
		// KV-backed class, ExportJobV2 the SQLite-backed replacement.
		exports: {
			ExportJob: exports.durableObject({
				storage: "legacy-kv",
			}),
			ExportJobV2: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
