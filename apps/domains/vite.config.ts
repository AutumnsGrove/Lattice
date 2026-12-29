import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { createGroveViteConfig } from "@autumnsgrove/infra/vite";
import tailwindcss from "@tailwindcss/vite";

// Variable specifier on purpose: adapter-cloudflare 7's ambient App.Platform
// (env: unknown) would stomp this app's Platform typing. Adapter 10 drops it.
const adapterSpecifier = "@sveltejs/adapter-cloudflare";
const { default: adapter } = await import(adapterSpecifier);

export default createGroveViteConfig(
	{
		plugins: [tailwindcss()],
		server: {
			port: 5174,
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
	},
);
