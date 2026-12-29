/**
 * Shared UI Presets
 *
 * Unified color and design presets used across the Grove ecosystem.
 * This ensures consistency between Plant signup and Arbor admin panel.
 */

export interface ColorPreset {
	/** Display name */
	name: string;
	/** Hex color value (e.g., "#16a34a") */
	hex: string;
	/** HSL values as string (e.g., "142 76% 36%") - used for CSS custom properties */
	hsl: string;
}

/**
 * Grove Nature Color Palette
 *
 * A curated set of colors inspired by nature, designed to feel
 * warm and organic. These appear in the signup flow and settings panel.
 */
export const COLOR_PRESETS: ColorPreset[] = [
	// Greens - The Grove
	{ name: "Grove Green", hex: "#16a34a", hsl: "142 76% 36%" },
	{ name: "Meadow Green", hex: "#22c55e", hsl: "142 76% 45%" },

	// Blues - Water
	{ name: "Ocean Blue", hex: "#0284c7", hsl: "200 90% 40%" },

	// Purples - Twilight
	{ name: "Deep Plum", hex: "#581c87", hsl: "274 79% 32%" },
	{ name: "Violet Purple", hex: "#8b5cf6", hsl: "271 76% 53%" },
	{ name: "Lavender", hex: "#a78bfa", hsl: "271 50% 68%" },

	// Pinks - Blossoms
	{ name: "Cherry Blossom", hex: "#ec4899", hsl: "330 81% 60%" },
	{ name: "Tulip Pink", hex: "#f9a8d4", hsl: "330 71% 79%" },

	// Warm - Autumn & Ember
	{ name: "Sunset Ember", hex: "#c2410c", hsl: "20 86% 42%" },
	{ name: "Golden Amber", hex: "#d97706", hsl: "38 92% 50%" },
	{ name: "Autumn Gold", hex: "#eab308", hsl: "43 96% 56%" },

	// Red - Cardinal
	{ name: "Cardinal Red", hex: "#dc2626", hsl: "0 75% 51%" },
];

/**
 * Default accent color (Grove Green)
 */
export const DEFAULT_ACCENT_COLOR = "#16a34a";

/**
 * Vine Color Presets
 *
 * Nature-inspired colors specifically for the vine/leaf background.
 * Skews toward greens and earth tones since vines are decorative foliage,
 * but includes the full palette for creative freedom.
 */
export const VINE_COLOR_PRESETS: ColorPreset[] = [
	// Greens - Natural foliage
	{ name: "Grove Green", hex: "#22c55e", hsl: "142 76% 45%" },
	{ name: "Forest", hex: "#15803d", hsl: "142 64% 30%" },
	{ name: "Sage", hex: "#6b8f71", hsl: "130 15% 49%" },
	{ name: "Moss", hex: "#4d7c0f", hsl: "85 78% 27%" },

	// Earth tones
	{ name: "Bark", hex: "#78716c", hsl: "20 5% 45%" },
	{ name: "Copper", hex: "#b45309", hsl: "28 92% 37%" },

	// Blues - Water
	{ name: "Ocean Blue", hex: "#0284c7", hsl: "200 90% 40%" },
	{ name: "Teal", hex: "#0d9488", hsl: "175 84% 32%" },

	// Purples
	{ name: "Violet Purple", hex: "#8b5cf6", hsl: "271 76% 53%" },
	{ name: "Lavender", hex: "#a78bfa", hsl: "271 50% 68%" },

	// Pinks & Warm
	{ name: "Cherry Blossom", hex: "#ec4899", hsl: "330 81% 60%" },
	{ name: "Golden Amber", hex: "#d97706", hsl: "38 92% 50%" },
];

/**
 * Font size scale
 *
 * A grove-wide text size, as a percentage of the browser's own default. The
 * range, the step, the key it is stored under and the CSS variable it is applied
 * through are all defined here so the settings API, the root layout and the
 * Arbor control cannot drift apart.
 */
export const FONT_SCALE = {
	/** site_settings key the scale is stored under */
	settingKey: "font_scale",
	/** CSS custom property the root layout applies it through (a multiplier, 1 = 100%) */
	cssVar: "--grove-font-scale",
	min: 80,
	max: 150,
	step: 10,
	default: 100,
} as const;

/**
 * Read a submitted or stored scale. Returns the whole percent, or null unless
 * it is a plain whole number inside the range and on a step.
 */
export function parseFontScale(value: unknown): number | null {
	if (typeof value !== "string" || !/^[0-9]{2,3}$/.test(value)) return null;
	const percent = Number(value);
	if (percent < FONT_SCALE.min || percent > FONT_SCALE.max) return null;
	return (percent - FONT_SCALE.min) % FONT_SCALE.step === 0 ? percent : null;
}

/**
 * The CSS multiplier for a stored scale. An absent or invalid value gives the
 * default, so a bad row can never leave a grove unreadable.
 */
export function fontScaleMultiplier(stored: string | undefined): number {
	return (parseFontScale(stored) ?? FONT_SCALE.default) / 100;
}

/**
 * A colour as the shape a CSS custom property accepts, or null.
 *
 * The settings API validates on write, but a value reaches a `<style>` tag at
 * render time and styling is where an unvalidated string becomes markup. This is
 * the same check in one place, so the write path and the render path cannot
 * drift — and so a row written before the check existed cannot inject.
 */
export function parseCssColor(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const hex = value.trim();
	return /^#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(hex) ? hex : null;
}

/** `parseCssColor` with a fallback, for reading a stored setting at render time. */
export function cssColor(value: unknown, fallback: string): string {
	return parseCssColor(value) ?? fallback;
}

/**
 * Font presets - imported from the canonical source in fonts.ts
 * This ensures consistency across the entire application
 */
export {
	fontPresets as FONT_PRESETS,
	fontCategoryLabels as FONT_CATEGORY_LABELS,
	DEFAULT_FONT,
	fontMap,
	validFontIds,
	getFontStack as getFontFamily,
	type FontPreset,
	type FontCategory,
} from "#lib/ui/tokens/fonts.js";
