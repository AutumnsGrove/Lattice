/**
 * The voices themselves, and how one is chosen (#1798, slice 5).
 *
 * Split out of `index.ts` so the persona helper can resolve a voice without
 * importing the module that also builds the one-shot prompt — that path is
 * retired now (#1924), and the persona is what replaced it.
 */

import { professional, quest, casual, poetic, minimal } from "./presets";
import type { VoicePreset } from "./types";

// =============================================================================
// Voice Registry
// =============================================================================

/**
 * All available voice presets
 */
export const VOICE_PRESETS: Record<string, VoicePreset> = {
	professional,
	quest,
	casual,
	poetic,
	minimal,
};

/**
 * Default voice preset ID
 */
export const DEFAULT_VOICE = "professional";

/**
 * Get a voice preset by ID
 */
export function getVoice(voiceId: string): VoicePreset {
	const voice = VOICE_PRESETS[voiceId];
	if (!voice) {
		console.warn(`Unknown voice preset: ${voiceId}, falling back to professional`);
		return VOICE_PRESETS[DEFAULT_VOICE];
	}
	return voice;
}

/**
 * Get list of all available voices for UI display
 */
export function getAllVoices() {
	return Object.values(VOICE_PRESETS).map((voice) => ({
		id: voice.id,
		name: voice.name,
		description: voice.description,
		preview: voice.preview,
		isDefault: voice.id === DEFAULT_VOICE,
	}));
}
