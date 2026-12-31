import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-warden",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		env: {
			DB: bindings.d1({
				name: "grove-warden",
				id: "85b07f03-f0c2-4b2a-bfb3-b607940e2317",
			}),
			TENANT_DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			NONCES: bindings.kv({
				id: "8967d0c659924c9f870d83012bee3ee6",
			}),
			RATE_LIMITS: bindings.kv({
				id: "b780371b9539489dac4c71d965c9f381",
			}),
		},
	},
});
