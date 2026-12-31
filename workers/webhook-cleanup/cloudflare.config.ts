import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-webhook-cleanup",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
		triggers: [
			triggers.scheduled({
				schedule: "0 3 * * *",
			}),
		],
		env: {
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			EXPORTS_BUCKET: bindings.r2({
				name: "grove-exports",
			}),
		},
	},
});
