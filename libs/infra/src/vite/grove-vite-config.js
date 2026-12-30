import { fileURLToPath } from "node:url";
import { sveltekit } from "@sveltejs/kit/vite";

/**
 * Creates a base Vite config for Grove SvelteKit apps.
 *
 * Includes: SvelteKit plugin, Lucide SSR noExternal.
 * Pass overrides to extend (arrays are concatenated, objects deep-merged).
 *
 * SvelteKit options live here rather than in a `svelte.config.js`: since Kit
 * 2.62 they can be passed to the `sveltekit()` plugin, and Kit 3 ignores the
 * config file entirely. Kit options go flat in the second argument (adapter,
 * csrf, csp, prerender, …) plus svelte-level ones like `preprocess`. Passing
 * nothing leaves the package on its `svelte.config.js` (engine and foliage
 * still keep one for svelte-package).
 *
 * @param {import('vite').UserConfig} overrides
 * @param {Parameters<typeof sveltekit>[0]} [sveltekitConfig] SvelteKit + svelte options for the plugin
 * @returns {import('vite').UserConfig}
 */
export function createGroveViteConfig(overrides = {}, sveltekitConfig) {
	// Under vitest there is no workerd: the Cloudflare Vite plugin rejects
	// SvelteKit's node ssr externals, so drop the adapter and let the kit
	// plugin run alone (cloudflare:workers is aliased to a mock below).
	let kitConfig = sveltekitConfig;
	if (process.env.VITEST && kitConfig) {
		const { adapter: _adapter, ...rest } = kitConfig;
		kitConfig = rest;
	}

	const base = {
		plugins: [sveltekit(kitConfig)],
		ssr: {
			noExternal: ["@lucide/svelte", /^@autumnsgrove\//],
		},
		// Tests run in node, not workerd: point cloudflare:workers at the mock.
		...(process.env.VITEST
			? {
					resolve: {
						alias: {
							"cloudflare:workers": fileURLToPath(
								new URL("../testing/cloudflare-workers.ts", import.meta.url),
							),
						},
					},
				}
			: {}),
	};

	return deepMergeConfig(base, overrides);
}

/**
 * @param {Record<string, any>} base
 * @param {Record<string, any>} overrides
 * @returns {Record<string, any>}
 */
function deepMergeConfig(base, overrides) {
	const result = { ...base };

	for (const [key, value] of Object.entries(overrides)) {
		const baseVal = result[key];
		if (Array.isArray(value) && Array.isArray(baseVal)) {
			result[key] = [...baseVal, ...value];
		} else if (
			value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			baseVal &&
			typeof baseVal === "object"
		) {
			result[key] = deepMergeConfig(baseVal, value);
		} else {
			result[key] = value;
		}
	}

	return result;
}
