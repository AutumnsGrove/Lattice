import { describe, expect, it } from "vitest";
import {
	calculateCost,
	getModel,
	getModelCapabilities,
	getModelCost,
	MODEL_REGISTRY,
	MODELS,
	RETIRED_MODELS,
	resolveModelId,
} from "./models.js";

const RETIRED = "deepseek/deepseek-v4.1-flash-1017";
const SUCCESSOR = MODELS.DEEPSEEK_V4_1_FLASH_1214;

describe("retired model IDs", () => {
	it("resolves a retired snapshot to the one that replaced it", () => {
		expect(resolveModelId(RETIRED)).toBe(SUCCESSOR);
	});

	it("leaves a live model alone", () => {
		expect(resolveModelId(SUCCESSOR)).toBe(SUCCESSOR);
	});

	it("leaves an unknown ID alone, so it can still be refused", () => {
		expect(resolveModelId("mystery/model-x")).toBe("mystery/model-x");
		expect(getModelCapabilities("mystery/model-x")).toBeNull();
	});

	it("answers capabilities from the successor, not the retired ID", () => {
		const capabilities = getModelCapabilities(RETIRED);

		expect(capabilities).not.toBeNull();
		expect(capabilities?.id).toBe(SUCCESSOR);
		expect(capabilities?.supportsTools).toBe(true);
		expect(capabilities).toEqual(getModelCapabilities(SUCCESSOR));
	});

	it("prices a retired ID at the successor's rate", () => {
		expect(getModelCost(RETIRED)).toEqual(getModelCost(SUCCESSOR));
		expect(calculateCost(RETIRED, 1_000_000, 1_000_000)).toBe(
			calculateCost(SUCCESSOR, 1_000_000, 1_000_000),
		);
	});

	it("finds the successor's entry with getModel", () => {
		expect(getModel(RETIRED)?.id).toBe(SUCCESSOR);
	});

	it("names only successors the registry actually has", () => {
		// A typo in retired.json would resolve to a model nothing knows, which is
		// the same brick this map exists to prevent.
		for (const [from, to] of Object.entries(RETIRED_MODELS)) {
			expect(resolveModelId(to), `${from} → ${to}`).toBe(to);
			expect(
				Object.values(MODEL_REGISTRY).some((entry) => entry.id === to),
				`${from} → ${to} is not in the registry`,
			).toBe(true);
		}
	});
});
