import { resolve } from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		globals: true,
		environment: "node",
		include: ["src/**/*.test.ts"],
	},
	resolve: {
		alias: {
			$lib: "/src/lib",
			"cloudflare:workers": resolve(__dirname, "../../libs/infra/src/testing/cloudflare-workers.ts"),
		},
	},
});
