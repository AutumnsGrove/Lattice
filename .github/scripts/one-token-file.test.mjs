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

/** Source ranges of every `@theme { … }` block in a stylesheet. */
function themeRanges(css) {
	const ranges = [];
	const open = /@theme\b[^{]*\{/g;
	let match;
	while ((match = open.exec(css))) {
		let depth = 1;
		let i = match.index + match[0].length;
		while (i < css.length && depth > 0) {
			if (css[i] === "{") depth++;
			else if (css[i] === "}") depth--;
			i++;
		}
		ranges.push([match.index + match[0].length, i]);
	}
	return ranges;
}

/**
 * A stylesheet's declarations split by whether they sit in an `@theme` block.
 *
 * @param {string} css
 * @returns {{ outside: string[], themed: string[] }}
 */
function declarationsByKind(css) {
	const ranges = themeRanges(css);
	const outside = [];
	const themed = [];
	for (const match of css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)) {
		const at = match.index;
		const inTheme = ranges.some(([start, end]) => at >= start && at < end);
		(inTheme ? themed : outside).push(match[1]);
	}
	return { outside, themed };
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

test("no stylesheet declares a custom property outside an @theme block", () => {
	const offenders = [];
	for (const file of cssSources(ROOT)) {
		if (ALLOWED.has(file)) continue;
		const { outside } = declarationsByKind(readFileSync(join(ROOT, file), "utf8"));
		if (outside.length > 0) {
			offenders.push(`${file}: ${outside.slice(0, 3).join(", ")}`);
		}
	}
	assert.deepEqual(
		offenders,
		[],
		`only ${[...ALLOWED].join(" and ")} may declare tokens; an app's own values go in @theme;\n${offenders.join("\n")}`,
	);
});

test("an app's @theme block may extend the theme but not re-declare a token", () => {
	// An app extends the theme inside `@theme { … }` — a font stack, say, which
	// may override prism's type tokens because every app brands its own fonts.
	// It may not shadow a colour, shadow or radius token: those are prism's.
	// The names an app's @theme block can shadow are the Tailwind 4 theme
	// variables in prism's tailwind.css (--color-grove-*, --radius-*, …) as much
	// as the tokens in grove-tokens.css (--grove-*, --shadow-grove-*, …), so the
	// forbidden set is built from both files.
	const appOwned = /^--(?:font|text|leading|tracking)-/;
	const prism = new Set();
	for (const file of ALLOWED) {
		for (const name of declaredProperties(readFileSync(join(ROOT, file), "utf8"))) {
			if (!appOwned.test(name)) prism.add(name);
		}
	}
	const offenders = [];
	for (const file of cssSources(ROOT)) {
		if (ALLOWED.has(file)) continue;
		const { themed } = declarationsByKind(readFileSync(join(ROOT, file), "utf8"));
		for (const name of themed) {
			if (prism.has(name)) offenders.push(`${file}: ${name}`);
		}
	}
	assert.deepEqual(
		offenders,
		[],
		`@theme may not re-declare a prism token;\n${offenders.join("\n")}`,
	);
});
