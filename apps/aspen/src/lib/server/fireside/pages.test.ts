/**
 * `read_page`'s readers: tenant-scoped, bounded, and quiet when the database is
 * not there — a failed read costs the model a fact, not the writer's turn.
 */

import { describe, expect, it, vi } from "vitest";
import { createPageLibrary, NO_PAGES, PAGE_TEXT_CHARS } from "./pages";

interface Answers {
	all?: (sql: string, bindings: unknown[]) => unknown;
	first?: (sql: string, bindings: unknown[]) => unknown;
}

function fakeDb(answers: Answers) {
	const prepare = vi.fn<(sql: string) => unknown>((sql) => ({
		bind: (...bindings: unknown[]) => ({
			all: async () => answers.all?.(sql, bindings) ?? { results: [] },
			first: async () => answers.first?.(sql, bindings) ?? null,
		}),
	}));
	return { prepare } as unknown as D1Database;
}

describe("createPageLibrary", () => {
	it("lists the writer's pages, scoped to the tenant", async () => {
		const seen: { sql: string; bindings: unknown[] }[] = [];
		const db = fakeDb({
			all: (sql, bindings) => {
				seen.push({ sql, bindings });
				return {
					results: [{ slug: "about", title: "About", type: "page", updated_at: 1_768_234_673 }],
				};
			},
		});

		const library = createPageLibrary(db, "tenant-1");
		expect(await library.index()).toEqual([
			{ slug: "about", title: "About", type: "page", updatedAt: 1_768_234_673 },
		]);
		expect(seen[0]?.sql).toContain("WHERE tenant_id = ?");
		expect(seen[0]?.bindings[0]).toBe("tenant-1");
	});

	it("reads one page by slug, scoped to the tenant", async () => {
		const seen: { sql: string; bindings: unknown[] }[] = [];
		const db = fakeDb({
			first: (sql, bindings) => {
				seen.push({ sql, bindings });
				return {
					slug: "about",
					title: "About",
					description: "Who writes here",
					type: "page",
					markdown_content: "I keep a garden of small things.",
					updated_at: 1_768_234_673,
				};
			},
		});

		const page = await createPageLibrary(db, "tenant-1").read("about");
		expect(page).toMatchObject({
			slug: "about",
			title: "About",
			description: "Who writes here",
			markdown: "I keep a garden of small things.",
			truncated: false,
		});
		expect(seen[0]?.sql).toContain("WHERE tenant_id = ? AND slug = ?");
		expect(seen[0]?.bindings).toEqual(["tenant-1", "about"]);
	});

	it("bounds a long page and says it was cut", async () => {
		const db = fakeDb({
			first: () => ({
				slug: "long",
				title: "Long",
				description: null,
				type: "page",
				markdown_content: "a".repeat(PAGE_TEXT_CHARS + 50),
				updated_at: 1_768_234_673,
			}),
		});

		const page = await createPageLibrary(db, "tenant-1").read("long");
		expect(page?.truncated).toBe(true);
		expect(page?.markdown).toHaveLength(PAGE_TEXT_CHARS);
	});

	it("returns null for a slug that does not exist", async () => {
		const db = fakeDb({ first: () => null });
		expect(await createPageLibrary(db, "tenant-1").read("nope")).toBeNull();
	});

	it("reads as nothing when the database is missing or broken", async () => {
		const broken = fakeDb({
			all: () => {
				throw new Error("D1 down");
			},
			first: () => {
				throw new Error("D1 down");
			},
		});
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});

		expect(createPageLibrary(undefined, "tenant-1")).toBe(NO_PAGES);
		expect(await createPageLibrary(broken, "tenant-1").index()).toEqual([]);
		expect(await createPageLibrary(broken, "tenant-1").read("about")).toBeNull();

		spy.mockRestore();
	});
});
