/**
 * The curio error catalogue, checked against itself.
 *
 * These are the codes a Wanderer can end up looking at, so two things have to
 * hold: no two failures share a code (or a support thread cannot tell them
 * apart), and every entry is complete enough to be useful in a log as well as
 * on a page.
 *
 * The range table is in `errors.ts`; this file enforces the parts of it a
 * machine can check.
 */

import { describe, expect, it } from "vitest";
import { CURIO_ERRORS } from "./errors";

const entries = Object.entries(CURIO_ERRORS);

describe("CURIO_ERRORS", () => {
	it("defines at least one error", () => {
		expect(entries.length).toBeGreaterThan(0);
	});

	it("gives every error a distinct code", () => {
		const codes = entries.map(([, def]) => def.code);
		const duplicates = codes.filter((code, index) => codes.indexOf(code) !== index);
		expect(duplicates).toEqual([]);
	});

	it("uses a code a person could quote in a support thread", () => {
		for (const [key, def] of entries) {
			expect(def.code, key).toMatch(/^CURIO-(TL-)?\d{3}$/);
		}
	});

	it("says who can fix it", () => {
		for (const [key, def] of entries) {
			expect(["user", "admin", "bug"], key).toContain(def.category);
		}
	});

	it("has a message for the person and a message for the log", () => {
		for (const [key, def] of entries) {
			expect(def.userMessage.length, `${key} userMessage`).toBeGreaterThan(10);
			expect(def.adminMessage.length, `${key} adminMessage`).toBeGreaterThan(10);
			// The two are different audiences; the same string is one of them wasted.
			expect(def.userMessage, key).not.toBe(def.adminMessage);
		}
	});

	it("does not put implementation words in front of a Wanderer", () => {
		// The admin message is where the binding name and the table belong.
		for (const [key, def] of entries) {
			expect(def.userMessage, key).not.toMatch(
				/\b(D1|zod|upsert|binding|CURIO_DB|null|undefined)\b/i,
			);
		}
	});
});
