import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-vista-collector",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		triggers: [
			triggers.scheduled({
				schedule: "*/5 * * * *",
			}),
			triggers.scheduled({
				schedule: "0 0 * * *",
			}),
		],
		env: {
			CF_ACCOUNT_ID: bindings.text("04e847fa7655624e84414a8280b3a4d0"),
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			OBS_DB: bindings.d1({
				name: "grove-observability-db",
				id: "59e70f9e-8f9c-4021-96e5-1e130e753766",
			}),
		},
	},
});
