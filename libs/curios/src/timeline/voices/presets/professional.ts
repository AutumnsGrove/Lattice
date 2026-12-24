/**
 * Professional Voice Preset
 *
 * Clean, technical, matter-of-fact. Like a developer's changelog.
 * This is the default voice.
 */

import type { VoicePreset } from "../types";

export const professional: VoicePreset = {
	id: "professional",
	name: "Professional",
	description: "Clean and technical, like a developer's changelog",
	preview:
		"The auth system got most of the attention today, particularly around session edge cases.",

	persona: `Your voice is:
- Matter-of-fact and technically clear
- Like a developer writing notes for their future self
- Describing what happened, not how impressive it was

Never use cheerleader language (crushed it, on a roll, amazing), never open with commentary about productivity, and never use emojis. Start with the work itself.`,
};

export default professional;
