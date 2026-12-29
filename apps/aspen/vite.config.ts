import { execSync } from "node:child_process";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { createGroveViteConfig } from "@autumnsgrove/infra/vite";
import tailwindcss from "@tailwindcss/vite";

// Variable specifier on purpose: adapter-cloudflare 7's ambient App.Platform
// (env: unknown) would stomp this app's Platform typing. Adapter 10 drops it.
const adapterSpecifier = "@sveltejs/adapter-cloudflare";
const { default: adapter } = await import(adapterSpecifier);

// In CI builds, we don't have wrangler authentication.
// The AI binding (added for Petal) requires remote Cloudflare access -
// it can't be emulated locally and wrangler will error without auth.
// We skip prerendering in CI since it tries to emulate all bindings.
const isCI = process.env.CI === "true";

// Baked in at build time — workerd can't shell out to git at request time
// (no real process spawning in that sandbox), so this has to happen here,
// in the Node context Vite's config file runs in. Only meaningful for local
// dev builds; CI builds for real deployments read the branch they actually
// checked out (main/beta), which is harmless since the beta chip this drives
// only shows on localhost — see +layout.server.ts.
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
		// Two peer-variant copies of @sveltejs/kit can land in node_modules; SvelteKit's
		// request store then comes from a different copy than `sequence()`, which fails
		// every request with "Could not get the request store". Dedupe forces one copy
		// for the dev server. (TEMP, dev-stack only — revert if it doesn't help.)
		resolve: {
			dedupe: ["@sveltejs/kit"],
		},
		define: {
			__GIT_BRANCH__: JSON.stringify(getGitBranch()),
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
				configPath: "../../libs/engine/wrangler.toml",
				persist: {
					// Must match dev-stack.sh's shared_state (apps/aspen/.wrangler/state),
					// where migrations are applied. A different dir silently gets its own
					// stale copy of the D1 file.
					path: ".wrangler/state/v3",
				},
				// The proxy resolves .dev.vars next to configPath (libs/engine), but
				// Aspen's secrets (DEMO_MODE_SECRET, etc.) live in apps/aspen/.dev.vars.
				// Path is relative to configPath's directory.
				envFiles: ["../../apps/aspen/.dev.vars"],
				remoteBindings: false,
			},
		}),

		// Disable SvelteKit's built-in CSRF origin check for two reasons:
		//
		// 1. No wildcard support in SvelteKit 2.50.2 — respond.js line 93 uses
		//    Array.includes() for trustedOrigins matching. "https://*.grove.place"
		//    is compared literally and never matches "https://autumn.grove.place".
		//    This blocks multipart/form-data uploads (images) with a 403.
		//
		// 2. Proxy-incompatible — SvelteKit compares Origin against url.origin,
		//    which behind grove-router is the internal worker URL (workers.dev),
		//    not the user-facing subdomain. Multi-tenant subdomains can't be
		//    enumerated in a static array.
		//
		// Defense in depth: hooks.server.ts provides comprehensive CSRF validation
		// (tested in tests/integration/hooks/csrf.test.ts):
		// - Origin vs X-Forwarded-Host matching (proxy-safe)
		// - Session-bound HMAC tokens (timing-safe comparison)
		// - Token fallback when Origin is absent (fail-closed)
		csrf: {
			trustedOrigins: ["*"],
		},
		prerender: {
			// In CI, skip prerendering - the AI binding requires remote auth
			// that's not available in GitHub Actions. At runtime on Cloudflare,
			// all bindings are available. Prerendering would only help with
			// static routes which are already fast server-rendered.
			entries: isCI ? [] : ["*"],
			handleHttpError: ({ path, referrer, message }) => {
				// Ignore 404s for content pages - content is provided by consuming sites
				if (message.includes("404")) {
					console.warn(`Prerender skipping ${path}: ${message}`);
					return;
				}
				// Throw other errors
				throw new Error(message);
			},
			// In CI, ignore routes with `prerender = true` that weren't crawled
			// (since we use entries: [] to skip prerendering entirely)
			handleUnseenRoutes: isCI ? "ignore" : "fail",
		},
	},
);
