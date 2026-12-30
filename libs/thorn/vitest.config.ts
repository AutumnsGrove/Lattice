import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"cloudflare:workers": new URL("../infra/src/testing/cloudflare-workers.ts", import.meta.url)
				.pathname,
		},
	},
	test: {
		globals: true,
	},
});
