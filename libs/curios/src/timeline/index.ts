/**
 * Timeline Curio
 *
 * AI-powered daily development summaries from your GitHub activity.
 *
 * The day itself is written by the Lyra recipe, and lives next door: `./generate`
 * fetches the day, runs it through the tools and hands back the page; `./summary`
 * stores it where the site already reads it; `./day`, `./recipe` and `./record`
 * are its parts. None of that belongs here.
 *
 * What belongs here is everything around a day: the voices a tenant can pick, the
 * model picker's default, and the two constants the config screens share.
 *
 * The one-shot prompt path — `buildVoicedPrompt`, the presets' JSON prompts,
 * `context.ts`'s keyword streaks, and the OpenRouter shim — was replaced by the
 * recipe (#1798) and then deleted (#1924).
 */

import { DEFAULT_OPENROUTER_MODEL } from "@autumnsgrove/lumen-registry";

export { resolveTimelineModel, type TimelineModelChoice } from "./model";

// =============================================================================
// Svelte Components
// =============================================================================

export { default as Timeline } from "./Timeline.svelte";
export { default as Heatmap } from "./Heatmap.svelte";

// =============================================================================
// Voices
// =============================================================================

export {
	VOICE_PRESETS,
	DEFAULT_VOICE,
	getVoice,
	getAllVoices,
	resolvePersona,
	professional,
	quest,
	casual,
	poetic,
	minimal,
} from "./voices";

export type { VoicePreset, VoiceChoice, CustomVoiceConfig, GutterComment } from "./voices";

// =============================================================================
// Configuration
// =============================================================================

/**
 * Defaults for a tenant that has not saved a timeline config yet.
 *
 * Not a type for the row: the three routes that read `timeline_curio_config` say
 * what columns they read, in SQL, where the answer cannot drift from the table.
 */
export const DEFAULT_TIMELINE_CONFIG: {
	enabled: boolean;
	openrouterModel: string;
	voicePreset: string;
	timezone: string;
} = {
	enabled: false,
	openrouterModel: DEFAULT_OPENROUTER_MODEL,
	voicePreset: "professional",
	timezone: "America/New_York",
};

/**
 * Sentinel value for explicitly clearing a token via config update.
 * Send this value to delete an existing token (vs sending empty/null which preserves it).
 */
export const CLEAR_TOKEN_VALUE = "__CLEAR__";
