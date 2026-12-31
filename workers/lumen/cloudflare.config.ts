import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-lumen",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		env: {
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			RATE_LIMITS: bindings.kv({
				id: "427ae01e877f40bf8bb107bdb5f77442",
			}),
			WARDEN: bindings.worker({
				worker: "grove-warden",
			}),
			AI: bindings.ai({}),
		},
	},
});
