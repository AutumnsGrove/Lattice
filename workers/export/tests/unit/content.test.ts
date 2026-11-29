import { describe, expect, it } from "vitest";
import { buildPageMarkdown, buildPostMarkdown, timestampToIso } from "../../src/content";
import type { PageRecord, PostRecord } from "../../src/content";

/**
 * #1880: one page whose `updated_at` was an ISO string failed an entire export
 * with `RangeError: Invalid time value` in a toast. The column says INTEGER, but
 * SQLite stores whatever a writer binds, and two writers bound ISO text.
 *
 * So the frontmatter reader answers for the contents, not the schema: every
 * accepted shape becomes ISO-8601, and an unusable one is left out of the
 * frontmatter instead of throwing over a date.
 */
describe("timestampToIso", () => {
	it("reads unix seconds, which is what the column is supposed to hold", () => {
		expect(timestampToIso(1768868174)).toBe(new Date(1768868174 * 1000).toISOString());
	});

	it("reads the ISO text that broke the export", () => {
		expect(timestampToIso("2026-08-20T17:37:25.427Z")).toBe("2026-08-20T17:37:25.427Z");
	});

	it("reads milliseconds without mistaking them for seconds", () => {
		expect(timestampToIso(1787247445427)).toBe("2026-08-20T17:37:25.427Z");
	});

	it("answers null for nothing at all", () => {
		expect(timestampToIso(null)).toBeNull();
		expect(timestampToIso(undefined)).toBeNull();
		expect(timestampToIso("")).toBeNull();
		expect(timestampToIso("not a date")).toBeNull();
	});
});

const page = (overrides: Partial<PageRecord> = {}): PageRecord => ({
	id: "page-1",
	slug: "about",
	title: "About",
	description: null,
	markdown_content: "About this site.",
	type: "about",
	created_at: 1768868306,
	updated_at: 1768868306,
	...overrides,
});

const post = (overrides: Partial<PostRecord> = {}): PostRecord => ({
	id: "post-1",
	slug: "first-post",
	title: "First post",
	description: null,
	markdown_content: "Hello.",
	tags: null,
	status: "published",
	featured_image: null,
	published_at: 1762128000,
	created_at: 1768943427,
	updated_at: 1771281884,
	...overrides,
});

describe("frontmatter timestamps", () => {
	it("writes a page whose updated_at is ISO text instead of throwing", () => {
		const markdown = buildPageMarkdown(page({ updated_at: "2026-08-20T17:37:25.427Z" }));

		expect(markdown).toContain('updated_at: "2026-08-20T17:37:25.427Z"');
		expect(markdown).toContain('created_at: "2026-01-20T00:18:26.000Z"');
	});

	it("writes a post whose created_at is ISO text", () => {
		const markdown = buildPostMarkdown(
			post({ created_at: "2026-02-07T23:53:10.508Z" }),
			() => null,
		);

		expect(markdown).toContain('created_at: "2026-02-07T23:53:10.508Z"');
		expect(markdown).toContain('published_at: "2025-11-03T00:00:00.000Z"');
	});

	it("leaves out a timestamp it cannot read, and keeps the rest of the document", () => {
		const markdown = buildPostMarkdown(post({ updated_at: "not a date" }), () => null);

		expect(markdown).not.toContain("updated_at:");
		expect(markdown).toContain('created_at: "2026-01-20T21:10:27.000Z"');
		expect(markdown).toContain("Hello.");
	});

	it("still omits published_at when a post has never been published", () => {
		expect(buildPostMarkdown(post({ published_at: null }), () => null)).not.toContain(
			"published_at:",
		);
	});
});
