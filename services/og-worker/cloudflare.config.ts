import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-og",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
		workersDev: true,
		domains: ["og.grove.place"],
		env: {
			ENVIRONMENT: bindings.text("production"),
			OG_CACHE: bindings.kv({
				id: "77f9be07d0084992ab1318bea97f3ca2",
			}),
		},
	},
});
