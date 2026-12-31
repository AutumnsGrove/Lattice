import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-pulse-collector",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		workersDev: false,
		triggers: [
			triggers.scheduled({
				schedule: "0 1 * * *",
			}),
		],
		env: {
			OBS_DB: bindings.d1({
				name: "grove-observability-db",
				id: "59e70f9e-8f9c-4021-96e5-1e130e753766",
			}),
			PULSE_BUFFER: bindings.durableObject({
				worker: "grove-pulse-collector",
				exportName: "PulseBuffer",
			}),
		},
		exports: {
			PulseBuffer: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
