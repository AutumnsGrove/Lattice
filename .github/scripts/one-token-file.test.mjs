/**
 * One token file.
 *
 * Only prism may declare a CSS custom property, and only in two stylesheets:
 * grove-tokens.css holds the token VALUES, and tailwind.css is the Tailwind 4
 * mapping derived from them (checked against the v3 preset by prism's own
 * tailwind4-layer test). Nine stylesheets used to hold values — engine's copy,
 * five drifted app copies, aspen's shadcn set and amber's own palette — and the
 * same name meant different colours depending on which one an app pulled in.
 *
 * This runs from the `One Token File` CI job, scoped to `ui` (any .css or
 * .svelte change), not from prism's own test suite: prism's tests only run when
 * libs/prism is affected, so an app re-adding a local override would never meet
 * this guard. It is written as a repo-wide test the same way node-version is.
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const ROOT = new URL("../..", import.meta.url).pathname;
const CANONICAL = "libs/prism/src/lib/css/grove-tokens.css";
const ALLOWED = new Set([CANONICAL, "libs/prism/src/lib/css/tailwind.css"]);

/** Build output and third-party code, never sources. */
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

/**
 * Every source `.css` file in the workspace.
 *
 * @param {string} dir
 * @param {string[]} [found]
 * @returns {string[]} paths relative to the repository root.
 */
function cssSources(dir, found = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) cssSources(path, found);
		else if (entry.name.endsWith(".css")) found.push(relative(ROOT, path));
	}
	return found;
}

/**
 * Names of the custom properties a stylesheet declares.
 *
 * @param {string} css
 * @returns {string[]}
 */
function declaredProperties(css) {
	return [...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)].map((match) => match[1]);
}

test("finds the source tree, not just this test's directory", () => {
	const files = cssSources(ROOT);
	assert.ok(files.includes(CANONICAL), `${CANONICAL} not found under ${ROOT}`);
	assert.ok(files.length > 5, `expected more than 5 stylesheets, found ${files.length}`);
});

test("prism's grove-tokens.css declares the tokens", () => {
	const declared = declaredProperties(readFileSync(join(ROOT, CANONICAL), "utf8"));
	assert.ok(declared.length > 100, `expected >100 tokens, found ${declared.length}`);
	assert.ok(declared.includes("--grove-500"));
});

test("prism's tailwind.css is the only other declarer (the Tailwind 4 mapping)", () => {
	const declared = declaredProperties(
		readFileSync(join(ROOT, "libs/prism/src/lib/css/tailwind.css"), "utf8"),
	);
	assert.ok(declared.includes("--color-grove-500"), "the @theme mapping is declared there");
});

test("no stylesheet outside prism declares a custom property", () => {
	const offenders = [];
	for (const file of cssSources(ROOT)) {
		if (ALLOWED.has(file)) continue;
		const declared = declaredProperties(readFileSync(join(ROOT, file), "utf8"));
		if (declared.length > 0) {
			offenders.push(`${file}: ${declared.slice(0, 3).join(", ")}`);
		}
	}
	assert.deepEqual(
		offenders,
		[],
		`only ${[...ALLOWED].join(" and ")} may declare CSS custom properties;\n${offenders.join("\n")}`,
	);
});
