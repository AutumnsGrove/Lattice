import { describe, expect, it } from "vitest";
import { DEFAULT_OPENROUTER_MODEL, MODELS } from "@autumnsgrove/lumen-registry";
import { resolveTimelineModel } from "./model.js";

const RETIRED = "deepseek/deepseek-v4.1-flash-1017";

describe("resolveTimelineModel", () => {
	it("passes a live model through with nothing to say", () => {
		const choice = resolveTimelineModel(MODELS.DEEPSEEK_V4_1_FLASH_1214);

		expect(choice).toEqual({ model: MODELS.DEEPSEEK_V4_1_FLASH_1214, warning: null });
	});

	it("follows a retired ID to the model that replaced it", () => {
		// The stored config that bricked the 2026-12-20 night.
		const choice = resolveTimelineModel(RETIRED);

		expect(choice.model).toBe(MODELS.DEEPSEEK_V4_1_FLASH_1214);
		expect(choice.warning).toMatch(/retired/);
	});

	it("falls back to the default for an ID the registry never had", () => {
		const choice = resolveTimelineModel("mystery/model-x");

		expect(choice.model).toBe(DEFAULT_OPENROUTER_MODEL);
		expect(choice.warning).toMatch(/not in the registry/);
	});

	it("treats an empty stored value as the default, quietly", () => {
		expect(resolveTimelineModel(null)).toEqual({
			model: DEFAULT_OPENROUTER_MODEL,
			warning: null,
		});
		expect(resolveTimelineModel("   ")).toEqual({
			model: DEFAULT_OPENROUTER_MODEL,
			warning: null,
		});
	});
});
