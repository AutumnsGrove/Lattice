import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"cloudflare:workers": new URL("./src/testing/cloudflare-workers.ts", import.meta.url)
				.pathname,
		},
	},
	test: {
		globals: true,
		include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
	},
});
