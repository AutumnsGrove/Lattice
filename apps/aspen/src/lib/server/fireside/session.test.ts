/**
 * What the model sees as the conversation.
 *
 * The turn route reads the transcript before it appends the new message, so the
 * one thing a turn must never lose is the writer's newest line — the bug this
 * pins is a model that answers the page and asks again for what it was told.
 */

import { describe, expect, it } from "vitest";
import { renderTranscript, withCurrentMessage, type TranscriptMessage } from "./session";

const OPENING: TranscriptMessage = {
	role: "wisp",
	kind: "turn",
	content: "The page is blank. Tell me what you want to say.",
};

describe("withCurrentMessage", () => {
	it("adds the writer's newest line to the transcript the model sees", () => {
		const history = withCurrentMessage([OPENING], "Start with the grove.");

		expect(history.map((message) => message.role)).toEqual(["wisp", "user"]);
		expect(history[1]?.content).toBe("Start with the grove.");
	});

	it("does not print a retried message twice", () => {
		const messages: TranscriptMessage[] = [
			OPENING,
			{ role: "user", kind: "turn", content: "Start with the grove." },
		];

		const history = withCurrentMessage(messages, "  Start with the grove.  ");

		expect(history).toHaveLength(2);
		expect(history.filter((message) => message.role === "user")).toHaveLength(1);
	});

	it("puts the newest line last in the rendered transcript", () => {
		const rendered = renderTranscript(withCurrentMessage([OPENING], "Start with the grove."));

		expect(rendered).toContain("Start with the grove.");
		expect(rendered.lastIndexOf("Start with the grove.")).toBeGreaterThan(
			rendered.indexOf(OPENING.content),
		);
	});
});
