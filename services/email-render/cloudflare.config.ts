import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-email-render",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/worker.ts",
	},
});
