/**
 * A tenant's voice, as the recipe wants it (#1798, slice 5).
 *
 * The recipe is handed a *persona* — the lines that say how to write — rather than
 * the one-shot JSON prompt the presets used to carry. Every entry point that writes
 * a day turns a config row into a persona through here (the nightly worker, the
 * Archer manual route), so "custom" cannot mean two slightly different things.
 *
 * A custom voice has three fields and until #1924 only one of them reached the
 * model: `customSystemPrompt` became the persona, while the summary instructions
 * and the gutter style were saved, shown in Arbor, and quietly dropped. They are
 * how-to-write instructions like the rest of the persona, so they are appended to
 * it — a configured voice now means what its owner wrote.
 */

import { DEFAULT_VOICE, getVoice } from "./registry";
import type { CustomVoiceConfig } from "./types";

/** The voice fields a config row carries, in the shape the row stores them. */
export interface VoiceChoice {
	preset: string;
	custom?: CustomVoiceConfig | null;
}

export function resolvePersona(voice: VoiceChoice): string {
	if (voice.preset !== "custom") {
		return getVoice(voice.preset).persona;
	}

	const custom = voice.custom ?? {};
	// A custom voice with no prompt of its own is not a blank voice: it is the
	// default one, which is what the picker showed before anything was typed.
	const base = custom.systemPrompt?.trim() || getVoice(DEFAULT_VOICE).persona;

	const additions: string[] = [];
	const summary = custom.summaryInstructions?.trim();
	if (summary) {
		additions.push(summary);
	}
	const gutter = custom.gutterStyle?.trim();
	if (gutter) {
		additions.push(`For the asides beside a line: ${gutter}`);
	}

	if (additions.length === 0) {
		return base;
	}

	return `${base}\n\nHow this journal's owner wants it:\n\n${additions.join("\n\n")}`;
}
