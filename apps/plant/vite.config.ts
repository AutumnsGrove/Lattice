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
			platformProxy: {
				// `vite dev` gets platform.env from this proxy. Persist into Aspen's
				// shared state (where dev-stack.sh migrates and seeds) — any other dir
				// silently gets its own empty copy of D1/KV. See AGENT.md.
				persist: { path: "../aspen/.wrangler/state/v3" },
				remoteBindings: false,
			},
		}),
		// SvelteKit's built-in CSRF protection with explicit trusted origins.
		// hooks.server.ts provides additional origin validation for all state-changing requests.
		csrf: {
			trustedOrigins: [
				"https://grove.place",
				"https://*.grove.place",
				"http://localhost:*",
				"http://127.0.0.1:*",
			],
		},
	},
);
