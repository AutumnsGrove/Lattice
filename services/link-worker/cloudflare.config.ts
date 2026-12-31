import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-link",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
		workersDev: true,
		domains: ["link.grove.place"],
		env: {
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
		},
	},
});
