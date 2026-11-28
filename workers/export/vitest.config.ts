import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * Two kinds of test in this worker, and only one of them needs a runtime:
 *
 * - `unit` — the archive writer, the catalog's limits, the frontmatter escaping.
 *   Pure functions over byte arrays, so they run in Node and stay fast.
 * - `workflow` — the real `ExportWorkflow` against real D1 and R2 in workerd.
 *   Bindings are declared here rather than read from wrangler.toml so the suite
 *   never touches a production database id.
 *
 * The workflows binding is required even though the worker declares its own:
 * `introspectWorkflow()` reads it off `env`.
 */
export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "unit",
					environment: "node",
					include: ["tests/unit/**/*.test.ts", "src/**/*.test.ts"],
				},
			},
			{
				plugins: [
					cloudflareTest({
						main: "./src/index.ts",
						miniflare: {
							compatibilityDate: "2025-12-01",
							compatibilityFlags: ["nodejs_compat"],
							d1Databases: ["DB"],
							r2Buckets: ["IMAGES", "EXPORTS_BUCKET"],
							workflows: {
								EXPORT_WORKFLOW: { name: "grove-export", className: "ExportWorkflow" },
							},
						},
					}),
				],
				test: {
					name: "workflow",
					include: ["tests/workflow/**/*.test.ts"],
					globalSetup: ["./tests/workflow/global-setup.ts"],
					testTimeout: 60_000,
					// Real workerd, real SQLite, real R2. One export at a time keeps the
					// assertions readable and matches how a tenant actually behaves.
					fileParallelism: false,
				},
			},
		],
	},
});
