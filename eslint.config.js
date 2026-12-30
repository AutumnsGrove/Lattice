import js from "@eslint/js";
import tseslint from "typescript-eslint";
import svelte from "eslint-plugin-svelte";
import oxlint from "eslint-plugin-oxlint";
import globals from "globals";

export default tseslint.config(
	// Global ignores
	{
		ignores: [
			"**/dist/**",
			"**/.svelte-kit/**",
			"**/build/**",
			"**/*.d.ts",
			// Deprecated / archived code — not actively maintained, don't lint it
			"**/_deprecated/**",
			"**/_archived/**",
			"**/archived/**",
			// Parked in the junk drawer — not actively maintained
			"**/_junkdrawer/**",
			// Generated / vendored files
			"**/node_modules/**",
			"**/.venv/**",
			// Cloudflare build artifacts
			"**/.wrangler/**",
			"**/.cloudflare/**",
			// Test coverage output
			"**/coverage/**",
			// eslint-plugin-svelte doesn't support <svelte:boundary> yet (parser crash)
			"**/PassageTransition.svelte",
		],
	},

	// JS / TypeScript files — recommended rules
	js.configs.recommended,
	...tseslint.configs.recommended,

	// Turn off ESLint rules that Oxlint already covers.
	// Oxlint runs those same rules 50-100x faster in Rust — no point doubling up.
	oxlint.configs["flat/recommended"],

	// Explicit overrides for rules Oxlint owns that may slip through the mapping.
	// Keep this list short — if it grows, something is wrong with the oxlint plugin.
	{
		rules: {
			"@typescript-eslint/no-explicit-any": "off", // oxlint: typescript/no-explicit-any
			"no-unused-vars": "off", // oxlint: no-unused-vars (prefer TS version)
			"@typescript-eslint/no-unused-vars": "off", // oxlint: typescript/no-unused-vars

			// TypeScript handles undefined variable checking at compile time via @types/*
			// and lib.dom.d.ts — no-undef in ESLint is redundant and produces false
			// positives for every global TypeScript knows about. This is the canonical
			// recommendation from the typescript-eslint team.
			"no-undef": "off",

			// CJS require() is used in some Cloudflare Worker scripts and build tools.
			// Address gradually — warn rather than error until cleaned up.
			"@typescript-eslint/no-require-imports": "warn",

			// New in eslint 10's recommended set — not adopted yet; its own follow-up sweep.
			"no-useless-assignment": "off",
			"preserve-caught-error": "off",
		},
	},

	// Tailwind / PostCSS configs use CJS require() for plugins — this is intentional
	// and expected for the CommonJS config format these tools use.
	{
		files: ["**/tailwind.config.{js,cjs}", "**/postcss.config.{js,cjs}"],
		rules: {
			"@typescript-eslint/no-require-imports": "off",
		},
	},

	// Node.js scripts (.mjs build/sync scripts in workers and scripts/)
	// ESLint doesn't know their runtime environment without this.
	{
		files: ["**/*.mjs", "**/scripts/**/*.{js,ts}", "**/workers/*/scripts/**"],
		languageOptions: {
			globals: {
				...globals.node,
			},
		},
	},

	// Svelte files — eslint-plugin-svelte handles template-aware linting:
	// reactive statements, runes, unused props, a11y, and more.
	...svelte.configs["flat/recommended"],
	{
		rules: {
			// New in eslint-plugin-svelte 3's recommended set — not adopted yet;
			// each needs a codebase sweep, so keep them off until then.
			"svelte/no-navigation-without-resolve": "off",
			"svelte/require-each-key": "off",
			"svelte/no-unused-svelte-ignore": "off",
			"svelte/prefer-svelte-reactivity": "off",
			"svelte/no-useless-children-snippet": "off",
			"svelte/prefer-writable-derived": "off",
		},
	},
	{
		files: ["**/*.svelte", "**/*.svelte.ts"],
		languageOptions: {
			parserOptions: {
				// Wire up typescript-eslint inside <script lang="ts"> blocks and
				// .svelte.ts rune modules, which eslint-plugin-svelte 3 parses too.
				parser: tseslint.parser,
			},
		},
		rules: {
			// eslint-plugin-svelte 3 marks valid-compile recommended: false, so it
			// is not in flat/recommended. Keep compiler errors failing lint while
			// ignoring compiler warnings (Svelte 5.63's deprecation notices).
			"svelte/valid-compile": ["error", { ignoreWarnings: true }],
		},
	},
);
