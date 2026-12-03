/**
 * A voice, and how one is chosen (#1798, #1924).
 *
 * The one-shot prompt used to live here too: a `Commit` list, a rendered JSON
 * request and a `VoicePromptResult` to carry it. None of that has a reader since
 * the cutover — the recipe takes the `persona` lines and owns everything else —
 * so it went with the prompt path.
 *
 * What is left is what still has a reader: the identity a tenant picks from
 * (`id`, `name`, `description`, `preview`) and the voice lines the instructions
 * carry.
 */

/** One aside, in the shape `timeline_summaries.gutter_content` stores it. */
export interface GutterComment {
	anchor: string;
	type: "comment";
	content: string;
}

export interface VoicePreset {
	id: string;
	name: string;
	description: string;
	preview: string;
	/**
	 * The voice lines on their own, without a prompt's JSON rules. What the Lyra
	 * recipe's instructions carry.
	 */
	persona: string;
}

/** A tenant's own voice, as the config row stores it. */
export interface CustomVoiceConfig {
	systemPrompt?: string;
	summaryInstructions?: string;
	gutterStyle?: string;
}
