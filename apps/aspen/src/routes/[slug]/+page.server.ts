import { SITE_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import {
	extractHeaders,
	type GutterItem,
	type Header,
	renderMarkdown,
	applyLinkPolicy,
} from "@autumnsgrove/grove-markdown";
import type { PageServerLoad } from "./$types.js";
import { linkPolicyFromContext } from "#lib/server/link-policy.js";
import { env as cloudflareEnv } from "cloudflare:workers";

interface HeroData {
	title?: string;
	subtitle?: string;
	cta?: {
		text: string;
		link: string;
	};
}

interface PageData {
	id: string;
	slug: string;
	title: string;
	description: string;
	type: string;
	markdown_content?: string;
	html_content?: string;
	hero?: string;
	gutter_content?: string;
	font?: string;
}

/**
 * Dynamic page route for tenant pages stored in D1
 * Handles /about, /contact, /services, and any custom pages
 */
export const load: PageServerLoad = async ({ params, platform, locals }) => {
	const { slug } = params;
	const tenantId = locals.tenantId;
	const db = cloudflareEnv.DB;

	// Reserved slugs that have their own routes
	const reservedSlugs = ["blog", "admin", "auth", "verify"];
	if (reservedSlugs.includes(slug)) {
		throwGroveError(404, SITE_ERRORS.RESERVED_SLUG, "Site");
	}

	if (!db || !tenantId) {
		throwGroveError(404, SITE_ERRORS.PAGE_NOT_FOUND, "Site");
	}

	try {
		const pageData = (await db
			.prepare(
				`SELECT id, slug, title, description, type, markdown_content, html_content, hero, gutter_content, font
         FROM pages
         WHERE tenant_id = ? AND slug = ?`,
			)
			.bind(tenantId, slug)
			.first()) as PageData | null;

		if (!pageData) {
			throwGroveError(404, SITE_ERRORS.PAGE_NOT_FOUND, "Site");
		}

		// Parse hero JSON
		let hero: HeroData | null = null;
		if (pageData.hero && typeof pageData.hero === "string") {
			try {
				hero = JSON.parse(pageData.hero);
			} catch (e) {
				console.warn(`Failed to parse hero for page ${slug}:`, e);
				hero = null;
			}
		}

		// Outbound link policy for this tenant (#1682)
		const linkPolicy = linkPolicyFromContext(locals.context);

		// Generate HTML from markdown if not stored
		let htmlContent = pageData.html_content;
		const rawMarkdown = pageData.markdown_content || "";
		if (!htmlContent && rawMarkdown && typeof rawMarkdown === "string") {
			htmlContent = renderMarkdown(rawMarkdown, { linkPolicy: linkPolicy.policy });
		}

		// Stored HTML predates this policy, or the account aged into trust — either
		// way, rewrite the links in place rather than re-rendering the body.
		htmlContent = applyLinkPolicy(htmlContent ?? "", linkPolicy.policy);

		// Extract headers from raw markdown for table of contents
		// Note: ContentWithGutter will add IDs to headers client-side based on this data
		const headers = extractHeaders(rawMarkdown);

		// Safe JSON parsing for gutter content
		let gutterContent: GutterItem[] = [];
		if (pageData.gutter_content && typeof pageData.gutter_content === "string") {
			try {
				const parsedGutter = JSON.parse(pageData.gutter_content) as GutterItem[];
				// Process gutter items: convert markdown to HTML for comment/markdown items
				gutterContent = parsedGutter.map((item) => {
					if ((item.type === "comment" || item.type === "markdown") && item.content) {
						return {
							...item,
							content: renderMarkdown(item.content),
						};
					}
					return item;
				});
			} catch (e) {
				console.warn(`Failed to parse gutter_content for page ${slug}:`, e);
				gutterContent = [];
			}
		}

		return {
			page: {
				id: pageData.id,
				slug: pageData.slug,
				title: pageData.title,
				description: pageData.description || "",
				type: pageData.type || "page",
				hero,
				content: htmlContent || "",
				headers,
				gutterContent,
				font: pageData.font || "default",
			},
		};
	} catch (err) {
		// Pass through HTTP errors
		if ((err as { status?: number }).status) throw err;
		console.error(`Error loading page ${slug}:`, err);
		throwGroveError(500, SITE_ERRORS.PAGE_LOAD_FAILED, "Site");
	}
};
