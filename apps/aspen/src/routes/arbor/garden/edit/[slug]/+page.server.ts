import { ARBOR_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { getTenantDb } from "@autumnsgrove/lattice/server/services/database";
import { loadCurioStatus } from "@autumnsgrove/curios/status";
import matter from "@11ty/gray-matter";
import type { PageServerLoad } from "./$types.js";
import { isBetaDeployment } from "#lib/server/beta.js";
import { readAiKeySource } from "#lib/server/ai-key.js";
import { env as cloudflareEnv } from "cloudflare:workers";

interface PostRecord {
	slug: string;
	title: string;
	status?: string;
	tags?: string;
	description?: string;
	markdown_content?: string;
	html_content?: string;
	gutter_content?: string;
	last_synced?: string;
	updated_at?: string | number;
	published_at?: string | number;
	created_at?: string | number;
	blaze?: string | null;
}

export const load: PageServerLoad = async ({ params, platform, locals, url }) => {
	// Auth check happens in admin layout
	// Feature flags are loaded by admin layout and cascaded via data.flags
	const { slug } = params;

	if (!slug) {
		throwGroveError(400, ARBOR_ERRORS.FIELD_REQUIRED, "Arbor");
	}

	// Require tenant context for multi-tenant data access
	if (!locals.tenantId) {
		console.error("[Edit Post] No tenant ID found");
		throwGroveError(403, ARBOR_ERRORS.TENANT_CONTEXT_REQUIRED, "Arbor");
	}

	// Try D1 first using TenantDb for proper tenant scoping
	if (cloudflareEnv.DB) {
		try {
			const tenantDb = getTenantDb(cloudflareEnv.DB, {
				tenantId: locals.tenantId,
			});

			const post = await tenantDb.queryOne<PostRecord>("posts", "slug = ?", [slug]);

			if (post) {
				const curios = await loadCurioStatus(cloudflareEnv.DB, locals.tenantId);
				return {
					source: "d1",
					// The fire is available on an existing post for the same reason it is
					// on a new one: the writer may be stuck on the words they already have.
					// Presence, never the key.
					firesideEnabled: isBetaDeployment(locals, url),
					firesideHasKey: (await readAiKeySource(cloudflareEnv, locals.tenantId)) !== undefined,
					post: {
						...post,
						tags: post.tags ? JSON.parse(post.tags as string) : [],
						gutter_content: post.gutter_content || "[]",
					},
					curios,
				};
			}
		} catch (err) {
			console.error("[Edit Post] D1 fetch error:", err);
			// Fall through to filesystem fallback
		}
	}

	// Fallback to filesystem - need to read raw markdown
	try {
		// Use Vite's import.meta.glob to access raw markdown files
		const modules = import.meta.glob("/UserContent/Posts/*.md", {
			eager: true,
			query: "?raw",
			import: "default",
		}) as Record<string, string>;

		// Find the matching file
		const entry = Object.entries(modules).find(([filepath]) => {
			const filename = filepath.split("/").pop();
			if (!filename) return false;
			const fileSlug = filename.replace(".md", "");
			return fileSlug === slug;
		});

		if (!entry) {
			throwGroveError(404, ARBOR_ERRORS.RESOURCE_NOT_FOUND, "Arbor");
		}

		const rawContent = entry[1] as string;
		const { data, content: markdownContent } = matter(rawContent);

		// TODO: Load gutter content from UserContent/Posts/{slug}/gutter/manifest.json
		// For now, return empty gutter for filesystem posts
		return {
			source: "filesystem",
			firesideEnabled: false,
			firesideHasKey: false,
			post: {
				slug,
				title: (data.title as string) || "Untitled",
				date: (data.date as string) || new Date().toISOString().split("T")[0],
				tags: (data.tags as string[]) || [],
				description: (data.description as string) || "",
				markdown_content: markdownContent,
				gutter_content: "[]",
			},
			curios: [],
		};
	} catch (err) {
		if (err && typeof err === "object" && "status" in err && err.status === 404) throw err;
		console.error("Filesystem fetch error:", err);
		throwGroveError(500, ARBOR_ERRORS.LOAD_FAILED, "Arbor", { cause: err });
	}
};
