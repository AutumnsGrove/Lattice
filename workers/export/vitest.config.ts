import { defineConfig } from "vitest/config";

/**
 * Two kinds of test in this worker, and only one of them needs a runtime:
 *
 * - `unit` — the archive writer, the catalog's limits, the frontmatter escaping.
 *   Pure functions over byte arrays, so they run in Node and stay fast.
 * - `workflow` — the real `ExportWorkflow` against real D1 and R2, using the
 *   Workflows introspectors. That project lands with the workflow itself.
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
		],
	},
});
