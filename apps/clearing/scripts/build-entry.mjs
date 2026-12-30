/**
 * Post-Build: wrap the adapter's Worker entry with our scheduled() handler.
 *
 * adapter-cloudflare 10 writes its Worker into the Cloudflare Build Output
 * (`.cloudflare/output/v1/workers/<env>/bundle/`), and its manifest is
 * `partial` — modules are inferred from the bundle directory, so adding one
 * file there is all a custom entry needs.
 *
 * This script runs after `vite build` and uses esbuild to:
 * 1. Rename the adapter's entry (`index.js` → `sveltekit.js`) so our custom
 *    entry can import it as a module.
 * 2. Bundle all monitor code (config, health-checks, incident-manager,
 *    daily-history, utils) inline into `index.js`, keeping `./sveltekit.js`
 *    as an external import so SvelteKit's output is not re-bundled.
 *
 * The result in the bundle directory:
 * - `sveltekit.js` — SvelteKit's generated worker (fetch handler)
 * - `index.js`     — Our custom entry (delegates fetch to `sveltekit.js`,
 *                     adds `scheduled()` for the cron triggers)
 */

import { build } from "esbuild";
import { existsSync, readdirSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");

function findBundleDir() {
	const workersDir = resolve(projectRoot, ".cloudflare/output/v1/workers");
	if (!existsSync(workersDir)) return null;
	for (const env of readdirSync(workersDir)) {
		const bundle = resolve(workersDir, env, "bundle");
		if (
			(existsSync(resolve(bundle, "index.js")) || existsSync(resolve(bundle, "sveltekit.js"))) &&
			existsSync(resolve(bundle, "server.js"))
		) {
			return bundle;
		}
	}
	return null;
}

const bundleDir = findBundleDir();
if (!bundleDir) {
	console.error(
		"Error: No Worker bundle found in .cloudflare/output/v1/workers/*/bundle/. Run `vite build` first.",
	);
	process.exit(1);
}

const adapterEntry = resolve(bundleDir, "index.js");
const sveltekitWorker = resolve(bundleDir, "sveltekit.js");

// Step 1: Rename adapter entry (index.js → sveltekit.js)
if (!existsSync(sveltekitWorker)) {
	renameSync(adapterEntry, sveltekitWorker);
	if (existsSync(resolve(bundleDir, "index.js.map"))) {
		renameSync(resolve(bundleDir, "index.js.map"), resolve(bundleDir, "sveltekit.js.map"));
	}
	console.log("[build-entry] Renamed index.js → sveltekit.js");
}

// Step 2: Bundle our custom entry that wraps SvelteKit + adds scheduled()
await build({
	entryPoints: [resolve(projectRoot, "src/worker-entry.ts")],
	outfile: adapterEntry,
	bundle: true,
	format: "esm",
	target: "es2022",
	platform: "neutral",
	// Keep sveltekit.js as an external import — don't re-bundle SvelteKit's output.
	// cloudflare:workers is a workerd-only runtime module, never bundled.
	external: ["./sveltekit.js", "cloudflare:workers"],
	// Minify for smaller deployment
	minify: true,
	// Source maps for debugging cron failures
	sourcemap: true,
});

console.log("[build-entry] Compiled index.js successfully");
