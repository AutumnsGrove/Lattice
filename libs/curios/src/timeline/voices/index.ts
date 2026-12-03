/**
 * Voice Presets System
 *
 * Allows users to customize the "personality" of their timeline summaries.
 * Each voice defines how the AI writes about their daily coding activity.
 *
 * This is a barrel now. The one-shot prompt builder that used to live here —
 * `buildVoicedPrompt` and the preset `buildPrompt` halves it called — went with
 * the prompt path (#1924). What a preset is today is an identity and a persona.
 */

export { VOICE_PRESETS, DEFAULT_VOICE, getVoice, getAllVoices } from "./registry";
export { resolvePersona, type VoiceChoice } from "./persona";
export { professional, quest, casual, poetic, minimal } from "./presets";
export type { VoicePreset, CustomVoiceConfig, GutterComment } from "./types";
