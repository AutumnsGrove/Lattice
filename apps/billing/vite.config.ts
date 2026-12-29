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
		optimizeDeps: {
			exclude: ["gray-matter"],
		},
		build: {
			rollupOptions: {
				// gray-matter is excluded from dependency pre-bundling and externalized
				external: ["gray-matter"],
			},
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
		csrf: {
			trustedOrigins: [
				"https://billing.grove.place",
				"https://*.grove.place",
				"http://localhost:*",
				"http://127.0.0.1:*",
			],
		},
		csp: {
			mode: "nonce",
			directives: {
				"default-src": ["self"],
				"script-src": ["self"],
				"style-src": ["self", "unsafe-inline"],
				"img-src": ["self", "data:", "https://cdn.grove.place"],
				"font-src": ["self", "https://cdn.grove.place"],
				"connect-src": ["self", "https://grove.place", "https://*.grove.place"],
				"frame-ancestors": ["none"],
				"upgrade-insecure-requests": true,
			},
		},
	},
);
