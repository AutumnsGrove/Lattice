import { describe, expect, it } from "vitest";
import { classifyCompletionMiss } from "../../src/completion";

/**
 * `completeExport` returns false both when a cancel won the race and when this
 * step already did the same write on a previous attempt. Getting these the same
 * way round deletes a finished archive; getting them the other way round leaves
 * a cancelled export's parts in R2. So the decision is named, and tested.
 */
describe("classifyCompletionMiss", () => {
	const key = "exports/t/e/file.zip";

	it("is already complete when the row names this archive", () => {
		expect(classifyCompletionMiss({ status: "complete", r2_key: key }, key)).toBe(
			"already-complete",
		);
	});

	it("is cancelled when a cancel landed first", () => {
		expect(classifyCompletionMiss({ status: "cancelled", r2_key: null }, key)).toBe("cancelled");
		expect(classifyCompletionMiss({ status: "cancelled", r2_key: key }, key)).toBe("cancelled");
	});

	it("is closed for anything else, including a missing row", () => {
		expect(classifyCompletionMiss({ status: "failed", r2_key: key }, key)).toBe("closed");
		expect(classifyCompletionMiss({ status: "expired", r2_key: key }, key)).toBe("closed");
		expect(classifyCompletionMiss(null, key)).toBe("closed");
	});

	it("does not treat another archive's completion as ours", () => {
		expect(
			classifyCompletionMiss({ status: "complete", r2_key: "exports/t/e/other.zip" }, key),
		).toBe("closed");
	});
});
