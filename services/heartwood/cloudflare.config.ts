import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "groveauth",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		workersDev: true,
		placement: {
			mode: "smart",
		},
		domains: ["auth-api.grove.place"],
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
			triggers.scheduled({
				schedule: "0 0 * * *",
			}),
		],
		env: {
			AUTH_BASE_URL: bindings.text("https://login.grove.place"),
			ENVIRONMENT: bindings.text("production"),
			CDN_URL: bindings.text("https://cdn.grove.place"),
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			PUBLIC_SIGNUP_ENABLED: bindings.text("true"),
			DB: bindings.d1({
				name: "groveauth",
				id: "45eae4c7-8ae7-4078-9218-8e1677a4360f",
			}),
			ENGINE_DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			SESSION_KV: bindings.kv({
				id: "7cfbd9e67125405994b49ecf80a372a4",
			}),
			CDN_BUCKET: bindings.r2({
				name: "grove-cdn",
			}),
			ZEPHYR: bindings.worker({
				worker: "grove-zephyr",
			}),
			SESSIONS: bindings.durableObject({
				worker: "groveauth",
				exportName: "SessionDO",
			}),
		},
		exports: {
			SessionDO: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
