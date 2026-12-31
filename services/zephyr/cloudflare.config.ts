import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-zephyr",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
		env: {
			ENVIRONMENT: bindings.text("production"),
			EMAIL_RENDER_URL: bindings.text("https://grove-email-render.m7jv4v7npb.workers.dev"),
			DB: bindings.d1({
				name: "zephyr-logs",
				id: "a7038f4d-4850-428c-b816-f2636668852d",
			}),
			EMAIL_RENDER: bindings.worker({
				worker: "grove-email-render",
			}),
		},
	},
});
