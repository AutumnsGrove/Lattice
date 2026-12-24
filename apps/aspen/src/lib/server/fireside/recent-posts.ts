/**
 * The writer's published posts, for `read_my_recent_posts`.
 *
 * Titles plus a short excerpt of each: enough to hear rhythm and word choice,
 * short enough that the model does not start summarizing someone else's essay.
 */

import type { RecentPost } from "./tools";

export async function recentPostsFor(db: D1Database, tenantId: string): Promise<RecentPost[]> {
	const { results } = await db
		.prepare(
			`SELECT title, markdown_content
			   FROM posts
			  WHERE tenant_id = ? AND status = 'published'
			  ORDER BY published_at DESC
			  LIMIT 3`,
		)
		.bind(tenantId)
		.all<{ title: string; markdown_content: string }>();

	return (results ?? []).map((row) => ({
		title: row.title,
		// ~80 words: enough to hear a rhythm, short enough not to summarize it.
		excerpt: row.markdown_content.split(/\s+/).slice(0, 80).join(" "),
	}));
}
