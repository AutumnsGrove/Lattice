/**
 * The writer's other pages, for `read_page`.
 *
 * Pages live in the engine DB beside posts. The index is small — slug, title,
 * type, when it last changed — so the model can see what exists before asking
 * for one. Reading a page returns a bounded slice of its markdown: enough to
 * know what it says, never the whole site in one result.
 *
 * A failed read is `null`, not a thrown error. A broken query should cost the
 * model a fact, not the writer's turn — the reply they are waiting on does not
 * depend on this page existing.
 */

export interface PageEntry {
	slug: string;
	title: string;
	type: string;
	/** Unix seconds, as the `pages` table stores it. */
	updatedAt: number;
}

export interface PageBody extends PageEntry {
	description: string | null;
	markdown: string;
	/** True when the page was longer than the read allows and was cut. */
	truncated: boolean;
}

/** What `read_page` reads through, so tests can hand it pages without a database. */
export interface PageLibrary {
	index(): Promise<PageEntry[]>;
	read(slug: string): Promise<PageBody | null>;
}

/** How many pages the index lists. A writer with more has a site, not a list. */
export const PAGE_INDEX_LIMIT = 50;
/** How much of one page's markdown the model may read. */
export const PAGE_TEXT_CHARS = 4_000;

export const NO_PAGES: PageLibrary = {
	async index() {
		return [];
	},
	async read() {
		return null;
	},
};

interface PageRow {
	slug: string;
	title: string;
	type: string;
	updated_at: number;
}

interface PageBodyRow extends PageRow {
	description: string | null;
	markdown_content: string;
}

export function createPageLibrary(
	db: D1Database | undefined,
	tenantId: string | undefined,
): PageLibrary {
	if (!db || !tenantId) return NO_PAGES;

	return {
		async index() {
			try {
				const { results } = await db
					.prepare(
						`SELECT slug, title, type, updated_at
						   FROM pages
						  WHERE tenant_id = ?
						  ORDER BY slug ASC
						  LIMIT ?`,
					)
					.bind(tenantId, PAGE_INDEX_LIMIT)
					.all<PageRow>();

				return (results ?? []).map((row) => ({
					slug: row.slug,
					title: row.title,
					type: row.type,
					updatedAt: row.updated_at,
				}));
			} catch (cause) {
				console.error("Fireside read_page: page index failed", cause);
				return [];
			}
		},

		async read(slug) {
			try {
				const row = await db
					.prepare(
						`SELECT slug, title, description, type, markdown_content, updated_at
						   FROM pages
						  WHERE tenant_id = ? AND slug = ?`,
					)
					.bind(tenantId, slug)
					.first<PageBodyRow>();

				if (!row) return null;

				const markdown = row.markdown_content ?? "";
				const truncated = markdown.length > PAGE_TEXT_CHARS;

				return {
					slug: row.slug,
					title: row.title,
					type: row.type,
					updatedAt: row.updated_at,
					description: row.description,
					markdown: truncated ? markdown.slice(0, PAGE_TEXT_CHARS) : markdown,
					truncated,
				};
			} catch (cause) {
				console.error("Fireside read_page: page read failed", cause);
				return null;
			}
		},
	};
}
