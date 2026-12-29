import { defineConfig } from "vitest/config";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { createGroveViteConfig } from "@autumnsgrove/infra/vite";

// Variable specifier on purpose: adapter-cloudflare 7's ambient App.Platform
// (env: unknown) would stomp this app's Platform typing. Adapter 10 drops it.
const adapterSpecifier = "@sveltejs/adapter-cloudflare";
const { default: adapter } = await import(adapterSpecifier);

export default defineConfig({
	...(createGroveViteConfig(
		{
			server: {
				hmr: {
					overlay: false,
				},
			},
			resolve: {
				conditions: ["browser"],
			},
		},
		{
			preprocess: vitePreprocess(),

			adapter: adapter({
				routes: {
					include: ["/*"],
					exclude: ["<all>"],
				},
			}),
			alias: {
				$lib: "./src/lib",
				$components: "./src/lib/components",
				$server: "./src/lib/server",
				$types: "./src/lib/types",
			},
		},
	) as any),
	test: {
		include: ["src/**/*.{test,spec}.{js,ts}"],
		globals: true,
		environment: "jsdom",
		setupFiles: ["./src/tests/setup.ts"],
		server: {
			deps: {
				inline: [/svelte/],
			},
		},
		coverage: {
			provider: "v8",
			reporter: ["text", "html", "lcov"],
			exclude: ["node_modules/", "src/tests/", "**/*.d.ts", "**/*.config.*", ".svelte-kit/"],
			thresholds: {
				lines: 80,
				functions: 80,
				branches: 80,
				statements: 80,
			},
		},
	},
});
