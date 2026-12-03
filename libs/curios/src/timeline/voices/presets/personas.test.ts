/**
 * Every preset carries a voice the recipe can write with.
 *
 * The one-shot path is gone (#1924), so there is one place a preset's voice can
 * come from: `persona`. A preset without one would silently write in the
 * professional voice, and a preset that still carried JSON rules would read as a
 * prompt in the middle of the instructions.
 */

import { describe, expect, it } from "vitest";
import { VOICE_PRESETS } from "../index";

describe("preset personas", () => {
	for (const [id, preset] of Object.entries(VOICE_PRESETS)) {
		it(`${id} has a persona of its own`, () => {
			expect(preset.persona.trim().length).toBeGreaterThan(40);
			// The one-shot rules must not leak into the recipe's instructions.
			expect(preset.persona).not.toContain("valid JSON");
			expect(preset.persona).not.toContain("GENERATE THREE OUTPUTS");
		});
	}
});
