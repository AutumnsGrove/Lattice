import { describe, it, expect, afterEach } from "vitest";
import {
	WAYFINDER_PLATFORM_EMAIL,
	configureWayfinder,
	isWayfinder,
	wayfinderEmails,
} from "./wayfinder";

describe("Wayfinder identity", () => {
	afterEach(() => configureWayfinder(null));

	it("always knows the platform's own address", () => {
		configureWayfinder({});
		expect(isWayfinder(WAYFINDER_PLATFORM_EMAIL)).toBe(true);
		expect(isWayfinder("Autumn@Grove.Place")).toBe(true);
	});

	it("takes personal addresses from the bindings", () => {
		configureWayfinder({ WAYFINDER_EMAILS: "autumnbrown23@pm.me" });
		expect(isWayfinder("autumnbrown23@pm.me")).toBe(true);
		expect(isWayfinder("AUTUMNbrown23@PM.me")).toBe(true);
	});

	it("trims, lowercases and drops blanks", () => {
		configureWayfinder({ WAYFINDER_EMAILS: " One@Example.com , ,Two@Example.com " });
		expect(wayfinderEmails()).toEqual([
			WAYFINDER_PLATFORM_EMAIL,
			"one@example.com",
			"two@example.com",
		]);
	});

	it("forgets personal addresses when the bindings stop providing them", () => {
		configureWayfinder({ WAYFINDER_EMAILS: "someone@pm.me" });
		expect(isWayfinder("someone@pm.me")).toBe(true);

		configureWayfinder({});
		expect(isWayfinder("someone@pm.me")).toBe(false);
		expect(wayfinderEmails()).toEqual([WAYFINDER_PLATFORM_EMAIL]);
	});

	it("rejects everyone else, including nobody", () => {
		configureWayfinder({ WAYFINDER_EMAILS: "autumnbrown23@pm.me" });
		expect(isWayfinder("wanderer@example.com")).toBe(false);
		expect(isWayfinder(undefined)).toBe(false);
		expect(isWayfinder(null)).toBe(false);
		expect(isWayfinder("")).toBe(false);
	});

	it("keeps no personal address in tracked source", () => {
		// The platform's own address is the only one baked into the repo.
		configureWayfinder({ WAYFINDER_EMAILS: "autumnbrown23@pm.me" });
		const baked = wayfinderEmails().filter((email) => email === "autumnbrown23@pm.me");
		expect(baked).toHaveLength(1); // present only because the test configured it

		configureWayfinder({});
		expect(wayfinderEmails()).toEqual([WAYFINDER_PLATFORM_EMAIL]);
	});
});
