// tests/one-token-file.test.ts
//
// One file defines the design tokens.
//
// Prism's grove-tokens.css is the single place a custom property may be
// declared. Nine stylesheets used to do it — engine's copy, five drifted app
// copies, aspen's shadcn set and amber's own palette — and the same name meant
// different colours depending on which stylesheet an app pulled in. This test
// is the rule from the house standard ("one source of truth, imported
// everywhere") written down so drift fails CI instead of a screenshot.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = new URL("../../../", import.meta.url).pathname;
const CANONICAL = "libs/prism/src/lib/css/grove-tokens.css";

/** Directories that hold build output or third-party code, never sources. */
const SKIP_DIRS = new Set([
	"node_modules",
	"dist",
	".svelte-kit",
	".wrangler",
	".git",
	".worktrees",
	".venv",
	"_archived",
	"_junkdrawer",
]);

/** Every source `.css` file in the workspace. */
function cssSources(dir: string, found: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) cssSources(path, found);
		else if (entry.name.endsWith(".css")) found.push(relative(REPO_ROOT, path));
	}
	return found;
}

/** Names of custom properties declared in a stylesheet. */
function declaredProperties(css: string): string[] {
	return [...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)].map((match) => match[1]);
}

describe("one token file", () => {
	const files = cssSources(REPO_ROOT);

	it("finds the source tree, not just the test's own directory", () => {
		expect(files).toContain(CANONICAL);
		expect(files.length).toBeGreaterThan(5);
	});

	it("prism's grove-tokens.css declares the tokens", () => {
		const declared = declaredProperties(readFileSync(join(REPO_ROOT, CANONICAL), "utf8"));
		expect(declared.length).toBeGreaterThan(100);
		expect(declared).toContain("--grove-500");
	});

	it("no other stylesheet declares a token", () => {
		const offenders: string[] = [];
		for (const file of files) {
			if (file === CANONICAL) continue;
			const declared = declaredProperties(readFileSync(join(REPO_ROOT, file), "utf8"));
			if (declared.length > 0) {
				offenders.push(`${file}: ${declared.slice(0, 3).join(", ")}`);
			}
		}
		expect(offenders).toEqual([]);
	});
});
