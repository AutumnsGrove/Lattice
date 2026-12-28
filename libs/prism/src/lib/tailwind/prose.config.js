/**
 * Tailwind 4 bridge for Grove's prose theme.
 *
 * Tailwind 4 apps load the typography plugin from CSS (`@plugin
 * "@tailwindcss/typography"`), but the plugin still reads its customization
 * from `theme.extend.typography`, which CSS-first config can't express. Load
 * this file with `@config` alongside the plugin so the prose overrides stay
 * sourced from prose.js.
 *
 *   @plugin "@tailwindcss/typography";
 *   @config "../../../libs/prism/src/lib/tailwind/prose.config.js";
 */

import { groveProseConfig } from "./prose.js";

export default {
	theme: {
		extend: { ...groveProseConfig },
	},
};
