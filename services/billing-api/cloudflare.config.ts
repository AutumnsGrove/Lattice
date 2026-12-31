import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-billing-api",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		workersDev: false,
		placement: {
			mode: "smart",
		},
		triggers: [
			triggers.scheduled({
				schedule: "0 2 * * *",
			}),
		],
		env: {
			ENVIRONMENT: bindings.text("production"),
			BILLING_HUB_URL: bindings.text("https://billing.grove.place"),
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			CACHE_KV: bindings.kv({
				id: "78c2d912764641cc8696cce7e15f23b1",
			}),
			ZEPHYR: bindings.worker({
				worker: "grove-zephyr",
			}),
		},
	},
});
