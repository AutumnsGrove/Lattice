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
				"https://grove.place",
				"https://*.grove.place",
				"http://localhost:*",
				"http://127.0.0.1:*",
			],
		},
		prerender: {
			handleMissingId: "warn",
			handleHttpError: ({ status, path, referrer, referenceType }) => {
				// Ignore 404 errors, fail on others
				if (status === 404) return;
				throw new Error(`Failed to fetch ${path}: ${status}`);
			},
		},
	},
);
