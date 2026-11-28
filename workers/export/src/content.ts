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
	published_at: number | null;
	created_at: number;
	updated_at: number;
}

export interface PageRecord {
	id: string;
	slug: string;
	title: string;
	description: string | null;
	markdown_content: string;
	type: string;
	created_at: number;
	updated_at: number;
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
		lines.push(`published_at: "${new Date(post.published_at * 1000).toISOString()}"`);
	}
	lines.push(`created_at: "${new Date(post.created_at * 1000).toISOString()}"`);
	lines.push(`updated_at: "${new Date(post.updated_at * 1000).toISOString()}"`);
	lines.push("---", "");

	return `${lines.join("\n")}\n${post.markdown_content}`;
}

export function buildPageMarkdown(page: PageRecord): string {
	const lines = ["---", `title: "${escapeYamlString(page.title)}"`];

	if (page.description) lines.push(`description: "${escapeYamlString(page.description)}"`);
	lines.push(`slug: ${sanitizePathSegment(page.slug) || "untitled"}`);
	lines.push(`type: ${page.type}`);
	lines.push(`created_at: "${new Date(page.created_at * 1000).toISOString()}"`);
	lines.push(`updated_at: "${new Date(page.updated_at * 1000).toISOString()}"`);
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
		publishedAt: number | null;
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
				published_at: p.publishedAt ? new Date(p.publishedAt * 1000).toISOString() : null,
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
