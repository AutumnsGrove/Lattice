/**
 * Export V4 — what goes inside the zip
 *
 * The file layout and the words in it. Kept apart from the archive writer so the
 * shape of the export can be read (and tested) without a bucket.
 *
 * Layout is the one the old export attempted, so #1223's Portable Grove reader
 * has something stable to build on:
 *
 *   README.md · manifest.json · content-index.json
 *   posts/{slug}.md · pages/{slug}.md · images/{filename}
 */

import { ARCHIVE_PATHS } from "./limits";
import { sanitizePathSegment } from "./catalog";

export interface PostRecord {
	id: string;
	slug: string;
	title: string;
	description: string | null;
	markdown_content: string;
	tags: string | null;
	status: string;
	featured_image: string | null;
	published_at: Timestamp;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface PageRecord {
	id: string;
	slug: string;
	title: string;
	description: string | null;
	markdown_content: string;
	type: string;
	created_at: Timestamp;
	updated_at: Timestamp;
}

/**
 * A timestamp as it comes back from D1, which is not always what the column
 * promises. `pages.created_at` is INTEGER unix seconds, but SQLite is
 * dynamically typed and two writers stored ISO strings in it anyway, so the
 * honest type is both shapes (#1880).
 */
export type Timestamp = number | string | null | undefined;

/**
 * Read a timestamp, whatever shape it is in, and answer in ISO-8601 — or `null`
 * if there is nothing usable there.
 *
 * `value * 1000` on an ISO string is `NaN`, and `new Date(NaN).toISOString()`
 * throws `RangeError: Invalid time value`. That is what failed export v4 at 5%
 * with a JS error in a toast: one page row stored as text, and `assemble` was
 * built around the column's type rather than its contents. Inside an export,
 * nothing about the archive is worth throwing over a date.
 *
 * Numbers below 1e12 are unix seconds; above that they are milliseconds.
 */
export function timestampToIso(value: Timestamp): string | null {
	if (value === null || value === undefined || value === "") return null;

	const parsed =
		typeof value === "string" ? new Date(value) : new Date(value < 1e12 ? value * 1000 : value);
	if (isNaN(parsed.getTime())) return null;
	return parsed.toISOString();
}

export interface ItemCounts {
	posts: number;
	pages: number;
	images: number;
}

/** Where a blog post or page lands in the archive. */
export function docPath(kind: "posts" | "pages", slug: string): string {
	const safe = sanitizePathSegment(slug) || "untitled";
	return `${ARCHIVE_PATHS[kind]}/${safe}.md`;
}

/** Where an image lands in the archive. */
export function imagePath(filename: string): string {
	const safe = sanitizePathSegment(filename) || "image";
	return `${ARCHIVE_PATHS.images}/${safe}`;
}

/**
 * YAML escaping. A title containing `"` or a newline would otherwise let a post
 * rewrite its own frontmatter — or inject a second document.
 */
export function escapeYamlString(value: string): string {
	return value
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r")
		.replace(/\t/g, "\\t");
}

function parseTags(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.map(String) : [];
	} catch {
		return [];
	}
}

export function buildPostMarkdown(
	post: PostRecord,
	resolveImage: (reference: string) => string | null,
): string {
	const tags = parseTags(post.tags);
	const lines = ["---", `title: "${escapeYamlString(post.title)}"`];

	if (post.description) lines.push(`description: "${escapeYamlString(post.description)}"`);
	lines.push(`slug: ${sanitizePathSegment(post.slug) || "untitled"}`);
	if (tags.length > 0) {
		lines.push(`tags: [${tags.map((t) => `"${escapeYamlString(t)}"`).join(", ")}]`);
	}
	lines.push(`status: ${post.status}`);

	if (post.featured_image) {
		// Point at the copy in the archive when we have one, leave it alone when
		// it is an external URL that will still resolve.
		const local = resolveImage(post.featured_image);
		lines.push(`featured_image: ${local ?? post.featured_image}`);
	}

	if (post.published_at) {
		const published = timestampToIso(post.published_at);
		if (published) lines.push(`published_at: "${published}"`);
	}
	const created = timestampToIso(post.created_at);
	if (created) lines.push(`created_at: "${created}"`);
	const updated = timestampToIso(post.updated_at);
	if (updated) lines.push(`updated_at: "${updated}"`);
	lines.push("---", "");

	return `${lines.join("\n")}\n${post.markdown_content}`;
}

export function buildPageMarkdown(page: PageRecord): string {
	const lines = ["---", `title: "${escapeYamlString(page.title)}"`];

	if (page.description) lines.push(`description: "${escapeYamlString(page.description)}"`);
	lines.push(`slug: ${sanitizePathSegment(page.slug) || "untitled"}`);
	lines.push(`type: ${page.type}`);
	const created = timestampToIso(page.created_at);
	if (created) lines.push(`created_at: "${created}"`);
	const updated = timestampToIso(page.updated_at);
	if (updated) lines.push(`updated_at: "${updated}"`);
	lines.push("---", "");

	return `${lines.join("\n")}\n${page.markdown_content}`;
}

export function buildManifest(input: {
	username: string;
	mode: string;
	includeImages: boolean;
	counts: ItemCounts;
}): string {
	return JSON.stringify(
		{
			format_version: 4,
			generator: "Grove Export V4",
			site: input.username,
			generated_at: new Date().toISOString(),
			mode: input.mode,
			scope: {
				content: "tenant",
				note: "Posts, pages, and images belong to this site. Stored files are not included yet.",
			},
			include_images: input.includeImages,
			counts: input.counts,
			paths: {
				posts: `${ARCHIVE_PATHS.posts}/`,
				pages: `${ARCHIVE_PATHS.pages}/`,
				images: `${ARCHIVE_PATHS.images}/`,
			},
		},
		null,
		2,
	);
}

export function buildContentIndex(
	posts: {
		slug: string;
		title: string;
		tags: string | null;
		status: string;
		publishedAt: Timestamp;
	}[],
	pages: { slug: string; title: string; type: string }[],
): string {
	return JSON.stringify(
		{
			posts: posts.map((p) => ({
				type: "post",
				slug: p.slug,
				title: p.title,
				tags: parseTags(p.tags),
				status: p.status,
				published_at: timestampToIso(p.publishedAt),
				path: docPath("posts", p.slug),
			})),
			pages: pages.map((p) => ({
				type: "page",
				slug: p.slug,
				title: p.title,
				kind: p.type,
				path: docPath("pages", p.slug),
			})),
		},
		null,
		2,
	);
}

/**
 * The README says what is inside and, more importantly, what is *not*. An export
 * that quietly dropped a deleted image is worse than one that names it.
 */
export function buildReadme(input: {
	username: string;
	counts: ItemCounts;
	skipped: string[];
	includeImages: boolean;
}): string {
	const date = new Date().toISOString().split("T")[0];
	const lines = [
		"# Your Grove export",
		"",
		`Everything on **${input.username}.grove.place**, packed on ${date}.`,
		"",
		"## What's inside",
		"",
		`- ${input.counts.posts} posts, in \`${ARCHIVE_PATHS.posts}/\``,
		`- ${input.counts.pages} pages, in \`${ARCHIVE_PATHS.pages}/\``,
		imageLine(input.counts.images, input.includeImages),
		"- `manifest.json` — what this archive is and when it was made",
		"- `content-index.json` — a list of everything here, with paths",
		"",
		"## Reading it",
		"",
		"Posts and pages are plain Markdown with YAML frontmatter, so any editor opens them.",
		"Images are the originals you uploaded — not thumbnails or re-encoded copies.",
		"",
	];

	if (input.skipped.length > 0) {
		lines.push(
			"## What could not be included",
			"",
			`${input.skipped.length} file${input.skipped.length === 1 ? "" : "s"} no longer existed when this ` +
				"export ran, so it is not here:",
			"",
			...input.skipped.map((name) => `- \`${name}\``),
			"",
		);
	}

	lines.push("---", "", "*This is your data. You own it. Always have, always will.*");

	return lines.join("\n");
}

/** What to say about images, including when there is nothing to say. */
function imageLine(count: number, includeImages: boolean): string {
	if (!includeImages) return "- images were left out of this export";
	if (count === 0) return `- no images were uploaded to this site`;
	return `- ${count} images, in \`${ARCHIVE_PATHS.images}/\` at full size and original format`;
}

/** Human-readable size, for the email and the page. */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}
