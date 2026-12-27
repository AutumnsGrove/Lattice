// tests/tailwind4-layer.test.ts
//
// The Tailwind 4 layer (src/lib/css/tailwind.css) is generated from the v3
// preset (src/lib/tailwind/preset.js) and both ship while apps migrate one at a
// time. Until the preset is deleted, they must describe the same scales — this
// is the test that says so.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import preset from "../src/lib/tailwind/preset.js";

const css = readFileSync(new URL("../src/lib/css/tailwind.css", import.meta.url), "utf8");
const theme = (preset as Record<string, any>).theme.extend;

/** Every leaf of a nested colour map, as `name -> value`. */
function flattenColors(node: unknown, path: string[] = []): [string, string][] {
	if (typeof node === "string") return [[path.join("-"), node]];
	const out: [string, string][] = [];
	for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
		out.push(...flattenColors(value, key === "DEFAULT" ? path : [...path, key]));
	}
	return out;
}

/** Whitespace collapsed, so a wrapped declaration compares equal to one line. */
function norm(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/** A custom property's value in tailwind.css, normalised, or null. */
function cssVar(name: string): string | null {
	const match = css.match(new RegExp(`^\\s*${name}:\\s*([^;]+);`, "m"));
	return match ? norm(match[1]) : null;
}

/** True when an @utility block of that name declares `declaration`. */
function utilityDeclares(name: string, declaration: string): boolean {
	return new RegExp(
		`@utility ${name}\\s*\\{[^}]*${declaration.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
	).test(css);
}

describe("Tailwind 4 layer ↔ v3 preset", () => {
	it("every preset colour is a @color var with the same value", () => {
		const missing: string[] = [];
		for (const [name, value] of flattenColors(theme.colors)) {
			const expected = value.replace(/\s*\/\s*<alpha-value>/g, "");
			const actual = cssVar(`--color-${name}`);
			// Prettier lowercases hex literals; compare colours case-insensitively.
			const same =
				actual !== null && (actual.toLowerCase() === expected.toLowerCase() || actual === expected);
			if (!same) missing.push(`${name}: expected ${expected}, got ${actual}`);
		}
		expect(missing).toEqual([]);
	});

	it("colour utilities are inline (so scoped palettes still apply)", () => {
		// The colours block must live in `@theme inline`, not a plain @theme, or
		// bg-grove-500 would be frozen at :root and ignore .dark / .theme-aspen.
		const inlineBlock = css.match(/@theme inline \{([\s\S]*?)\n\}/)?.[1] ?? "";
		expect(inlineBlock).toContain("--color-grove-500: rgb(var(--grove-500));");
		expect(css).toContain("@custom-variant dark (&:where(.dark, .dark *));");
	});

	it("every preset scale has its theme variables", () => {
		const problems: string[] = [];
		for (const [name, stack] of Object.entries<string[]>(theme.fontFamily)) {
			if (cssVar(`--font-${name}`) !== norm(stack.join(", "))) problems.push(`--font-${name}`);
		}
		for (const [name, [size, opts]] of Object.entries<any[]>(theme.fontSize)) {
			if (cssVar(`--text-${name}`) !== size) problems.push(`--text-${name}`);
			if (opts?.lineHeight && cssVar(`--text-${name}--line-height`) !== opts.lineHeight)
				problems.push(`--text-${name}--line-height`);
			if (opts?.letterSpacing && cssVar(`--text-${name}--letter-spacing`) !== opts.letterSpacing)
				problems.push(`--text-${name}--letter-spacing`);
		}
		for (const [name, value] of Object.entries(theme.maxWidth)) {
			if (cssVar(`--container-${name}`) !== value) problems.push(`--container-${name}`);
		}
		for (const [name, value] of Object.entries(theme.borderRadius)) {
			if (cssVar(`--radius-${name}`) !== value) problems.push(`--radius-${name}`);
		}
		for (const [name, value] of Object.entries(theme.animation)) {
			if (cssVar(`--animate-${name}`) !== value) problems.push(`--animate-${name}`);
		}
		for (const [name, value] of Object.entries(theme.transitionTimingFunction)) {
			if (cssVar(`--ease-${name}`) !== value) problems.push(`--ease-${name}`);
		}
		for (const [name, value] of Object.entries(theme.backdropBlur)) {
			if (cssVar(`--blur-${name}`) !== value) problems.push(`--blur-${name}`);
		}
		expect(problems).toEqual([]);
	});

	it("named durations, z-indexes and the plugin utilities exist", () => {
		for (const [name, value] of Object.entries(theme.transitionDuration)) {
			expect(utilityDeclares(`duration-${name}`, `transition-duration: ${value};`)).toBe(true);
		}
		for (const [name, value] of Object.entries(theme.zIndex)) {
			expect(utilityDeclares(`z-${name}`, `z-index: ${value};`)).toBe(true);
		}
		for (const name of ["focus-grove", "focus-grove-inset", "scrollbar-hide"]) {
			expect(css).toContain(`@utility ${name} {`);
		}
		expect(css).toContain(".grove-prose {");
	});

	it("custom shadows fall back for Tailwind's ring variables", () => {
		// Tailwind 4 only registers @property for --tw-ring-shadow etc. when a
		// built-in shadow/ring utility is in the build. A lone shadow-grove-md
		// must still render, so every var() needs the 0 0 #0000 fallback (what v3
		// did). Without it box-shadow is invalid at computed-value time.
		const shadows = [...css.matchAll(/box-shadow:\s*([^;]+);/g)].map((m) =>
			m[1].replace(/\s+/g, " ").trim(),
		);
		const ours = shadows.filter((value) => value.includes("--tw-shadow"));
		expect(ours.length).toBe(Object.keys(theme.boxShadow).length);
		for (const value of ours) {
			expect(value).not.toMatch(
				/var\(--tw-(?:inset-shadow|inset-ring-shadow|ring-offset-shadow|ring-shadow)\)/,
			);
			expect(value).toContain("0 0 #0000");
		}
	});

	it("no theme variable refers to itself", () => {
		// A plain @theme entry is emitted into :root, so `--shadow-grove-sm:
		// var(--shadow-grove-sm)` is a cycle and renders nothing. Mapping a token
		// to the same-named theme var has to be `@theme inline`.
		const selfRefs: string[] = [];
		for (const match of css.matchAll(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/gim)) {
			const [, name, value] = match;
			if (new RegExp(`var\\(\\s*${name}\\s*[,)]`).test(value)) selfRefs.push(name);
		}
		expect(selfRefs).toEqual([]);
	});

	it("shadows are utilities, not theme variables (the token owns the name)", () => {
		// --shadow-grove-* are already :root variables from grove-tokens.css. A
		// --shadow-grove-* theme entry would have the same name and emit a
		// self-reference, so the utility reads the token instead.
		for (const [name, value] of Object.entries(theme.boxShadow)) {
			expect(cssVar(`--shadow-${name}`)).toBeNull();
			expect(value).toBe(`var(--shadow-${name})`);
			expect(utilityDeclares(`shadow-${name}`, `--tw-shadow: var(--shadow-${name});`)).toBe(true);
		}
	});

	it("every preset keyframe is emitted", () => {
		for (const name of Object.keys(theme.keyframes)) {
			expect(css).toContain(`@keyframes ${name} {`);
		}
	});
});
