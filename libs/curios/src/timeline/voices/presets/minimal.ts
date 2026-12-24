/**
 * Minimal Voice Preset
 *
 * Just the facts. Bullet points. No fluff.
 * For those who want pure signal, no style.
 */

import type { VoicePreset } from "../types";

export const minimal: VoicePreset = {
	id: "minimal",
	name: "Minimal",
	description: "Just the facts, bullet points only",
	preview: "Auth: session handling, token refresh. Timeline: UI polish. 3 repos, 12 commits.",

	persona: `Your voice is:
- Minimal, factual, no prose
- Short phrases, not sentences
- Technical accuracy over readability
- Like git commit messages

Skip articles, use shorthand (impl, fix, refactor, add, rm), keep the numbers, one idea per line.`,
};

export default minimal;
