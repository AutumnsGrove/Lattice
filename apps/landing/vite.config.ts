import { execSync } from "node:child_process";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { createGroveViteConfig } from "@autumnsgrove/infra/vite";
import tailwindcss from "@tailwindcss/vite";

// Variable specifier on purpose: adapter-cloudflare 7's ambient App.Platform
// (env: unknown) would stomp this app's Platform typing. Adapter 10 drops it.
const adapterSpecifier = "@sveltejs/adapter-cloudflare";
const { default: adapter } = await import(adapterSpecifier);

// Baked in at build time — same as apps/aspen/vite.config.ts. Only meaningful
// for local dev builds; drives the beta chip in arbor/+layout.svelte, which
// only shows on localhost — see arbor/+layout.server.ts.
function getGitBranch(): string {
	try {
		return execSync("git rev-parse --abbrev-ref HEAD", { encoding: "utf-8" }).trim();
	} catch {
		return "";
	}
}

export default createGroveViteConfig(
	{
		plugins: [tailwindcss()],
		define: {
			__GIT_BRANCH__: JSON.stringify(getGitBranch()),
		},
		optimizeDeps: {
			exclude: ["workers-og", "@autumnsgrove/gossamer"],
		},
		build: {
			rollupOptions: {
				external: ["workers-og"],
			},
		},
		ssr: {
			// Gossamer ships .svelte files that need processing during SSR.
			// Icons arrive through @autumnsgrove/prism, which resolves @lucide/svelte
			// via its `svelte` export condition, so no bare icon entry is needed.
			noExternal: ["@autumnsgrove/gossamer"],
		},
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
