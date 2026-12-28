---
title: "Prism Developer Guide"
description: "Single source of truth for colors, design tokens, and Tailwind configuration."
category: guides
guideCategory: design
lastUpdated: "2026-03-12"
aliases: []
tags:
  - prism
  - design-tokens
  - tailwind
  - css
  - dark-mode
---

# Prism Developer Guide

Prism (`@autumnsgrove/prism`) is the single source of truth for all colors, design tokens, and Tailwind configuration across the Grove ecosystem. Every app, every component library, every worker that needs a color gets it from Prism.

This guide covers how Prism works, how to add tokens, how apps consume it, and what to do when things go wrong.

## How Prism Works

Prism uses a three-layer architecture. Each layer builds on the one before it.

```
Layer 1: Raw hex tokens (TypeScript)
   libs/prism/src/lib/tokens/*.ts
   ↓
Layer 2: CSS custom properties
   libs/prism/src/lib/css/grove-tokens.css
   ↓
Layer 3: Tailwind 4 layer
   libs/prism/src/lib/css/tailwind.css
```

**Layer 1** defines the actual color values as TypeScript constants. The `grove` scale is forest greens, `cream` is warm off-whites, `bark` is earthy browns. Semantic mappings (`primary`, `accent`, `border`) and status colors (`success`, `warning`, `error`, `info`) build on these primitives.

**Layer 2** translates those values into CSS custom properties. Every colour is a full `oklch()` value (`--grove-600: oklch(62.71% 0.17 149.2)`), not an RGB/HSL channel triplet — consume it directly with `var(--token)`. Soft and translucent variants are derived with `color-mix()` (or an `oklch()` alpha). Semantic roles like `--surface`, `--accent`, and `--warning` carry both light and dark values.

**Layer 3** maps CSS variables to Tailwind utility classes in an `@theme inline` block. Colors reference the CSS properties directly (e.g., `var(--grove-600)`) so that `bg-grove-600`, `text-bark-900`, and `bg-surface` all work out of the box — Tailwind 4 applies opacity modifiers over any CSS colour. The layer also defines typography scales, animations, spacing, shadows, z-index, and component classes like `.grove-prose`.

### Package Exports

Prism exposes these subpaths:

| Import path | What you get |
|---|---|
| `@autumnsgrove/prism` | TypeScript token objects, glass utilities, contrast helpers |
| `@autumnsgrove/prism/css` | CSS custom properties (`grove-tokens.css`) |
| `@autumnsgrove/prism/tailwind.css` | Tailwind 4 layer (`@theme inline` mapping + utilities) |
| `@autumnsgrove/prism/tailwind/prose` | Grove's typography plugin overrides (`groveProseConfig`) |

Prism is a source-only package with zero build step, similar to `@autumnsgrove/infra`.

### One token file

`grove-tokens.css` is the **only** stylesheet in the repo that declares a token
value. Every app imports `@autumnsgrove/prism/css`; none of them re-declares the
palette, roles, or app-local copies of either. The one other declarer is prism's own
`tailwind.css` — the Tailwind 4 `@theme` mapping derived from the tokens.
`.github/scripts/one-token-file.test.mjs` fails if any stylesheet outside those two
declares a custom property outside an `@theme` block, or if an app's `@theme` block
re-declares a token (a colour, shadow or radius). An app may still add its own theme
values — a `@theme` font stack, an app-specific colour like `--color-domain-600`.
It runs from the `One Token File` CI job on any `.css`/`.svelte` change, so drift
goes red on its own PR rather than showing up as a slightly different colour on one
app.

Two apps carry their own brand palette, declared in the same file and applied by a
class on `<html>`:

| Scope | Class | Whose |
|---|---|---|
| Grove roles | (none — `:root` / `.dark`) | default for every app |
| Aspen | `.theme-aspen` / `.dark.theme-aspen` | aspen's purple accent and shadcn-shaped role names |
| Amber | `.theme-amber` / `.theme-amber[data-theme="light"]` | amber's dark-first palette |

`libs/engine/src/lib/styles/tokens.css` is a thin `@import` of prism kept so the
published `@autumnsgrove/lattice/styles/tokens.css` path still resolves; it declares
nothing of its own.

## How Apps Consume Prism

Every app needs two things from Prism: the Tailwind 4 CSS layer and the CSS tokens.
Tailwind 4 apps configure it entirely from `app.css` (no `tailwind.config.js`):

```css
@import 'tailwindcss';
@import '@autumnsgrove/prism/css';
@import '@autumnsgrove/prism/tailwind.css';

/* Engine components live in node_modules, so point Tailwind at the source */
@source '../../../libs/engine/src/lib';
```

The layer's colours live in `@theme inline` so they inline `var(--grove-500)`
rather than copying a value into `:root` — a scoped palette (`.dark`,
`.theme-aspen`) still changes what a utility renders. It also provides the `dark`
custom variant. An app may add its own `@theme` values (a Lexend font stack, an
app-specific colour like `--color-domain-600`) without overriding the base tokens.

This loads all CSS custom properties into `:root` (light mode) and `.dark` (dark mode).
Without the `@autumnsgrove/prism/css` import, every CSS variable the layer references
resolves to nothing and your colors disappear.

### 3. Package Dependency

Your app's `package.json` needs:

```json
{
  "dependencies": {
    "@autumnsgrove/prism": "workspace:*"
  }
}
```

All 8 apps and the engine currently depend on Prism this way.

## The Three Color Scales

### Grove (greens)

The primary brand color. `grove-600` (`#16a34a`) is the canonical primary, used for buttons, links, and brand elements. The scale runs from `grove-50` (lightest tint) to `grove-950` (darkest). Grove greens stay consistent across light and dark modes.

### Cream (warm off-whites)

Backgrounds and neutral surfaces. `cream-50` / `cream.DEFAULT` (`#fefdfb`) is the page background. No pure white anywhere. Every "white" surface carries a whisper of amber warmth.

### Bark (earthy browns)

Text and structural elements. `bark-900` / `bark.DEFAULT` (`#3d2914`) is body text. No cold grays. Text in Grove feels written, not printed.

## Dark Mode

Dark mode is driven by the `.dark` CSS class on a parent element. The CSS file (`grove-tokens.css`) overrides custom properties under `.dark {}`, so the same Tailwind classes produce different colors automatically.

### How the Scales Invert

The design philosophy: the grove at night is firelight and shadow, not a cold inversion.

- **Cream inverts to warm dark browns.** `--cream` goes from `254 253 251` (nearly white) to `26 22 18` (deep warm brown). These are the `darkCream` tokens.
- **Bark inverts to light cream tones.** `--bark` goes from `61 41 20` (dark brown text) to `245 242 234` (light cream text). These are the `darkBark` tokens.
- **Grove greens stay the same.** The forest is always green. Grove scale values do not change between modes.

### Dark Token Objects

In TypeScript, the dark mode equivalents are:

| Light | Dark | Purpose |
|---|---|---|
| `cream` | `darkCream` | Background surfaces |
| `bark` | `darkBark` | Text and foreground |
| `semantic` | `darkSemantic` | Role-based mappings |
| `status` | `darkStatus` | Status indicators |

Dark status colors use brighter defaults (e.g., `grove-400` instead of `grove-500` for success) and deep-tinted backgrounds to avoid blinding pops of color on dark surfaces.

### HSL Semantic Tokens

The `semantic-hsl.ts` file defines tokens as `HSLTokenSet` pairs with light and dark values:

```ts
export interface HSLTokenSet {
  light: string;
  dark: string;
}

// Example: surface token
const surface = {
  DEFAULT: { light: "0 0% 100%", dark: "25 18% 10%" },
  hover:   { light: "30 10% 96%", dark: "25 15% 13%" },
};
```

These values are written into `grove-tokens.css` as their `oklch()` equivalents under `:root` and `.dark`. The Tailwind layer references them directly with `var(--token)`. If you need to change what "surface" means in dark mode, change it in `semantic-hsl.ts` and then update the corresponding oklch value in `grove-tokens.css`.

## How to Add a New Color Token

Adding a token touches up to three files, depending on the kind of token.

### Adding a new shade to an existing scale

If you need, say, a `grove-575` between `grove-500` and `grove-600`:

1. Add the hex value in `libs/prism/src/lib/tokens/colors.ts`
2. Add the `oklch()` value in `libs/prism/src/lib/css/grove-tokens.css` under `:root`
3. Add the Tailwind mapping in `libs/prism/src/lib/css/tailwind.css`

If the token has a dark mode variant, also update the dark token file and the `.dark {}` block in the CSS.

### Adding a new semantic HSL token

For example, adding a `danger` semantic group:

1. Define the `HSLTokenSet` pairs in `libs/prism/src/lib/tokens/semantic-hsl.ts`
2. Add the token to the `HSL_SEMANTIC_TOKENS` object in the same file
3. Add the CSS custom properties in `grove-tokens.css` under both `:root` and `.dark`
4. Add the Tailwind color mapping in `css/tailwind.css` using `var(--token)`

### Adding a new status color

1. Add hex values to the `status` object in `libs/prism/src/lib/tokens/colors.ts`
2. Add the dark variant to `darkStatus` in `libs/prism/src/lib/tokens/dark.ts`
3. Update CSS and Tailwind as above

### Export checklist

If you add a new named export (a new scale or type), make sure it appears in:

- `libs/prism/src/lib/tokens/index.ts` (token barrel)
- `libs/prism/src/index.ts` (package barrel)

## The `groveColors` Rename

The tokens barrel (`libs/prism/src/lib/tokens/index.ts`) renames the `grove` color scale to `groveColors` on export:

```ts
export { grove as groveColors } from "./colors.js";
```

This exists because Foliage's theme system also exports a `grove` object (the default Grove theme). Without the rename, any file importing from both Prism and Foliage would hit a name collision. When you import from `@autumnsgrove/prism`, you get `groveColors`. The raw `grove` name is only available inside `tokens/colors.ts` itself.

## Why Things Break

### Missing colors / invisible elements

If Tailwind classes like `bg-grove-600` produce no visible color, the CSS custom properties are probably not loaded. Check that your app's CSS imports `@autumnsgrove/prism/css` alongside `@autumnsgrove/prism/tailwind.css`.

### Tailwind purging your classes

Tailwind 4 only scans your app's own sources by default. If you use Prism tokens in engine components, your app's `app.css` must point `@source` at the engine source:

```css
@source '../../../libs/engine/src/lib';
```

Classes constructed dynamically (e.g., `` `bg-grove-${level}` ``) are never generated. Use the full class name or an explicit safelist.

### Dark mode not working

Dark mode requires the `.dark` class on an ancestor element (typically `<html>` or `<body>`). The `dark` variant comes from `@autumnsgrove/prism/tailwind.css` (`@custom-variant dark (&:is(.dark, .dark *))`) — don't redeclare it in the app. If dark mode tokens are missing or wrong, check the `.dark {}` block in `grove-tokens.css`.

### Stale builds

Prism is source-only (no build step), so changes to token files take effect immediately for any consumer that re-runs its own build. If you see stale colors after editing Prism, restart your dev server. The SvelteKit dev server sometimes caches resolved modules.

### One colour representation

Every colour custom property is a full `oklch()` value (or a `color-mix()` derived from one). Do not wrap a token in `rgb()` or `hsl()` — `var(--grove-600)` is already a complete colour, and Tailwind 4 applies opacity modifiers over any CSS colour. To add alpha in plain CSS use `color-mix(in srgb, var(--token) 20%, transparent)`. The TypeScript token files still hold their source hex/HSL values; convert them to `oklch()` when writing them into `grove-tokens.css`.

## Key Files

| File | Purpose |
|---|---|
| `libs/prism/package.json` | Package definition, three export paths |
| `libs/prism/src/index.ts` | Main barrel export |
| `libs/prism/src/lib/tokens/colors.ts` | Grove, cream, bark, semantic, status hex values |
| `libs/prism/src/lib/tokens/dark.ts` | Dark mode equivalents (darkCream, darkBark, darkSemantic, darkStatus) |
| `libs/prism/src/lib/tokens/semantic-hsl.ts` | HSL token pairs for CSS properties (light + dark) |
| `libs/prism/src/lib/tokens/seasons.ts` | Four seasonal palettes (spring, summer, autumn, winter) |
| `libs/prism/src/lib/tokens/index.ts` | Token barrel (grove renamed to groveColors here) |
| `libs/prism/src/lib/css/grove-tokens.css` | The only file that declares CSS custom properties: `:root`, `.dark`, `.theme-aspen`, `.theme-amber` |
| `libs/prism/src/lib/css/tailwind.css` | Tailwind 4 layer with colors, typography, animations, utilities |
| `libs/prism/src/lib/tailwind/prose.js` | Typography plugin overrides (`groveProseConfig`) |

## Future: Icon Gateway (#1448)

Prism will eventually route all icons in the monorepo through `@autumnsgrove/prism/icons`. Currently 384 files import directly from lucide-svelte across 8 packages.

The pattern mirrors how Prism already handles colors: a zero-dependency Manifest with semantic groups (nav, state, nature, season, action, feature, auth, metric, phase, tool, blaze, chrome) lives in `@autumnsgrove/prism/icons`. An Adapter layer at `@autumnsgrove/prism/icons/lucide` wraps the actual lucide-svelte dependency, making icon packs swappable with a one-file change.

Icon lookups are forgiving via Proxy, accepting case and delimiter variations. See issue #1448 and the detailed plan at `docs/plans/planned/prism-icon-gateway.md`.

## Quick Checklist: Adding a New Token

1. Define the hex value in `tokens/colors.ts` (and `tokens/dark.ts` if it has a dark variant)
2. If it is an HSL semantic token, add the `HSLTokenSet` in `tokens/semantic-hsl.ts`
3. Add CSS custom properties in `css/grove-tokens.css` under `:root` (and `.dark` if applicable)
4. Add the Tailwind color mapping in `css/tailwind.css`
5. Export any new named constants from `tokens/index.ts` and `src/index.ts`
6. Run `pnpm run check` in `libs/prism/` to verify TypeScript types
7. Run `pnpm run test:run` in `libs/prism/` to verify tests pass
8. Restart dev servers in any apps you want to test against
