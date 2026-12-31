import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-paused",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
	},
});
