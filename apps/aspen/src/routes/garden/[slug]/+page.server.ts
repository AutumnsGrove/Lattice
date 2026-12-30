import {
	getPostBySlug,
	processAnchorTags,
	extractHeaders,
	renderMarkdown,
	type GutterItem,
} from "@autumnsgrove/grove-markdown";
import { applyLinkPolicy, type LinkPolicy } from "@autumnsgrove/grove-markdown";
import { SITE_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import { getTenantDb } from "@autumnsgrove/lattice/server/services/database";
import * as cache from "@autumnsgrove/lattice/server/services/cache";
import { emailsMatch } from "@autumnsgrove/lattice/utils/user";
import {
	getApprovedComments,
	getCommentCount,
	getCommentSettings,
	buildCommentTree,
} from "@autumnsgrove/lattice/server/services/reeds";
import type { PageServerLoad } from "./$types.js";
import { linkPolicyFromContext } from "#lib/server/link-policy.js";
import { isBetaDeployment } from "#lib/server/beta.js";
import { postCacheKey, readPostCacheGeneration } from "#lib/server/post-cache.js";
import { listMessages } from "#lib/server/fireside/session.js";
import { buildTranscript, type TranscriptEntry } from "#lib/server/fireside/transcript.js";
import { env as cloudflareEnv } from "cloudflare:workers";

// Disable prerendering - D1 posts are fetched dynamically at runtime
export const prerender = false;

interface Header {
	level: number;
	id: string;
	text: string;
}

interface PostRecord {
	slug: string;
	title: string;
	description?: string;
	markdown_content?: string;
	html_content?: string;
	gutter_content?: string;
	tags?: string;
	status?: string;
	published_at?: number;
	created_at?: number;
	updated_at?: number;
	font?: string;
	featured_image?: string;
	blaze?: string;
	spark_prompt?: string | null;
	fireside_assisted?: number;
	fireside_session_id?: string | null;
}

/** Resolved blaze definition (label, icon, color) */
interface BlazeDefinition {
	label: string;
	icon: string;
	color: string;
}

/** Cached post data - the fully processed result */
interface CachedPost {
	slug: string;
	title: string;
	date: string;
	tags: string[];
	description: string;
	content: string;
	headers: Header[];
	gutterContent: GutterItem[];
	font: string;
	author: string;
	featured_image?: string;
	created_at?: string;
	updated_at?: string;
	blaze?: string | null;
	blazeDefinition?: BlazeDefinition | null;
	spark_prompt?: string | null;
	/** Derived attribution: the flag is the truth, the marker is presentation. */
	firesideAssisted: boolean;
	firesideTranscript: PublicTranscript | null;
}

/**
 * The published conversation behind a post, when the writer chose to share it.
 *
 * It rides along with the post in the cache — the spec's own instruction — which
 * is why turning the transcript off has to purge `garden:<tenant>:<slug>`: a stale
 * disclosure is worse than either honest answer.
 */
interface PublicTranscript {
	publishedAt: number | null;
	entries: TranscriptEntry[];
}

/** The owner's end of the disclosure: which session, and whether it is public. */
interface TranscriptSwitch {
	sessionId: string;
	transcriptPublic: boolean;
}

/** Cache configuration */
const CACHE_TTL_SECONDS = 300; // 5 minutes for KV cache

export const load: PageServerLoad = async ({ params, locals, platform, setHeaders, url }) => {
	const { slug } = params;
	const tenantId = locals?.tenantId;

	// Outbound link policy for this tenant (#1682). Free tier and young accounts
	// get `rel="nofollow ugc"`, because a link farm's product is link equity.
	const tenantLinkPolicy = linkPolicyFromContext(locals.context);

	// Get author name from context (needed for cache key and response)
	const context = locals.context;
	const authorName = context?.type === "tenant" ? context.tenant.name : "Grove Author";

	// Determine if logged-in user is the tenant owner (can edit this post)
	const isOwner =
		locals.user &&
		context?.type === "tenant" &&
		emailsMatch(context.tenant.ownerId, locals.user.email);

	// The writer's own switch for the transcript. Read per request and never cached:
	// the session belongs to a person, so it must not ride in the payload every
	// visitor shares. Beta only, because the route that flips it is 404 elsewhere.
	const transcriptSwitch =
		isOwner && tenantId && cloudflareEnv.DB && isBetaDeployment(locals, url)
			? await readTranscriptSwitch(cloudflareEnv.DB, tenantId, slug)
			: null;

	try {
		// Try to get from KV cache first, or compute from D1/filesystem
		const kv = cloudflareEnv.CACHE_KV;
		const db = cloudflareEnv.DB;

		// The key carries the tenant (isolation) and its current generation, so a
		// purge in flight cannot be re-cached underneath it — see
		// lib/server/post-cache.ts for why a delete alone does not hold.
		// `null` generation means the counter could not be read — skip the cache
		// rather than guess a key. A cold read is cheaper than a stale unpublish.
		const generation = kv && db && tenantId ? await readPostCacheGeneration(kv, tenantId) : null;

		if (kv && db && tenantId && generation !== null) {
			const cachedPost = await cache.getOrSet<CachedPost | null>(
				kv,
				postCacheKey(tenantId, generation, slug),
				{
					ttl: CACHE_TTL_SECONDS,
					compute: async () => {
						return await fetchAndProcessPost(slug, tenantId, db, authorName);
					},
				},
			);

			if (cachedPost) {
				// Demo mode also personalizes the rendered header (demo chip),
				// same as owner status — must skip public caching too, or a
				// demo-authenticated visit gets served to every other visitor
				// for up to a day (stale-while-revalidate) regardless of cookies.
				if (isOwner || locals.isDemoMode) {
					setHeaders({ "Cache-Control": "private, max-age=300" });
				} else {
					setHeaders({
						"Cache-Control": "public, max-age=300, s-maxage=300",
						"CDN-Cache-Control": "max-age=3600, stale-while-revalidate=86400",
						Vary: "Cookie",
					});
				}

				// Load comments (not cached — always fresh from D1)
				const { comments, commentTotal, commentSettings } = await loadComments(db, tenantId, slug);
				return {
					post: withLinkPolicy(cachedPost, tenantLinkPolicy.policy),
					isOwner: isOwner || false,
					comments,
					commentTotal,
					commentSettings,
					noindex: tenantLinkPolicy.noindex,
					transcriptSwitch,
				};
			}
		} else if (db && tenantId) {
			// No KV available, fall back to direct D1 (no caching)
			const post = await fetchAndProcessPost(slug, tenantId, db, authorName);
			if (post) {
				const { comments, commentTotal, commentSettings } = await loadComments(db, tenantId, slug);
				return {
					post: withLinkPolicy(post, tenantLinkPolicy.policy),
					isOwner: isOwner || false,
					comments,
					commentTotal,
					commentSettings,
					noindex: tenantLinkPolicy.noindex,
					transcriptSwitch,
				};
			}
		}

		// Fall back to filesystem (UserContent) for local dev
		if (typeof globalThis.Buffer !== "undefined") {
			const post = getPostBySlug(slug);

			if (post) {
				return {
					post: {
						...post,
						font: "default",
						author: authorName,
						created_at: undefined,
						updated_at: undefined,
						blaze: null as string | null,
						blazeDefinition: null as BlazeDefinition | null,
						spark_prompt: null as string | null,
						firesideAssisted: false,
						firesideTranscript: null,
					},
					isOwner: isOwner || false,
					comments: [],
					commentTotal: 0,
					commentSettings: null,
					transcriptSwitch: null,
				};
			}
		}

		// Post not found
		if (!db) {
			console.error("DB binding not available - check Cloudflare Pages D1 bindings");
		}
		throwGroveError(404, SITE_ERRORS.POST_NOT_FOUND, "Site");
	} catch (err) {
		// If it's already a SvelteKit error, rethrow it
		if ((err as { status?: number })?.status) {
			throw err;
		}
		// Diagnostic logging — deep-extracts cause chain (CacheError wraps the real error)
		const errName = err instanceof Error ? err.constructor.name : typeof err;
		const errMessage = err instanceof Error ? err.message : String(err);
		// CacheError stores cause as a property; Error objects serialize to {} so extract manually
		const rawCause =
			err instanceof Error && "cause" in err
				? (err as Error & { cause?: unknown }).cause
				: undefined;
		const causeInfo =
			rawCause instanceof Error
				? { name: rawCause.constructor.name, message: rawCause.message, stack: rawCause.stack }
				: rawCause;
		// Go one deeper — if the cause itself has a cause (e.g., CacheError → Error → root)
		const deepCause =
			rawCause instanceof Error && "cause" in rawCause
				? (rawCause as Error & { cause?: unknown }).cause
				: undefined;
		const deepCauseInfo =
			deepCause instanceof Error
				? { name: deepCause.constructor.name, message: deepCause.message, stack: deepCause.stack }
				: deepCause;
		console.error(`[garden/${slug}] POST_LOAD_FAILED — ${errName}: ${errMessage}`, {
			tenantId,
			hasKV: !!cloudflareEnv.CACHE_KV,
			hasDB: !!cloudflareEnv.DB,
			cause: causeInfo,
			deepCause: deepCauseInfo,
			stack: err instanceof Error ? err.stack : undefined,
		});
		throwGroveError(500, SITE_ERRORS.POST_LOAD_FAILED, "Site");
	}
};

/**
 * Load Reeds comments for a blog post.
 * Fails gracefully — comments are non-critical for page rendering.
 * Per-post toggle (commentSettings.comments_enabled) controls visibility.
 */
/**
 * Rewrite outbound links on a post for the current policy.
 *
 * Applied after every cache read rather than inside the cached compute, so the
 * stored copy never carries a policy that has since changed (an account passing
 * 14 days, or upgrading off the free tier).
 */
function withLinkPolicy(post: CachedPost, policy: LinkPolicy): CachedPost {
	return { ...post, content: applyLinkPolicy(post.content ?? "", policy) };
}

async function loadComments(db: D1Database, tenantId: string, slug: string) {
	try {
		const tenantDb = getTenantDb(db, { tenantId });

		// Get the post ID from slug
		const post = await tenantDb.queryOne<{ id: string }>("posts", "slug = ?", [slug]);

		if (!post) {
			return { comments: [], commentTotal: 0, commentSettings: null };
		}

		const [rawComments, commentTotal, commentSettings] = await Promise.all([
			getApprovedComments(tenantDb, post.id).catch(() => []),
			getCommentCount(tenantDb, post.id).catch(() => 0),
			getCommentSettings(tenantDb).catch(() => null),
		]);

		const comments = buildCommentTree(rawComments);

		return { comments, commentTotal, commentSettings };
	} catch (err) {
		console.error("[Reeds] Failed to load comments:", err);
		return { comments: [], commentTotal: 0, commentSettings: null };
	}
}

/**
 * Fetch post from D1 and process it (markdown, headers, gutter content)
 * This is the "compute" function for cache.getOrSet()
 */
async function fetchAndProcessPost(
	slug: string,
	tenantId: string,
	db: D1Database,
	authorName: string,
): Promise<CachedPost | null> {
	const tenantDb = getTenantDb(db, { tenantId });

	const post = await tenantDb.queryOne<PostRecord>("posts", "slug = ? AND status = ?", [
		slug,
		"published",
	]);

	if (!post) {
		return null;
	}

	// Extract headers from markdown for TOC (this generates IDs)
	const headers = post.markdown_content ? extractHeaders(post.markdown_content) : [];

	// Render without the link policy: this result is stored in KV, and the policy
	// changes as an account ages or upgrades. It is applied on the way out, after
	// the cache read, so a cached post cannot carry yesterday's policy.
	let htmlContent = post.html_content;
	if (!htmlContent && post.markdown_content) {
		// renderMarkdown handles heading IDs and sanitization
		htmlContent = renderMarkdown(post.markdown_content);
	}

	// Process anchor tags
	const processedHtml = processAnchorTags(htmlContent || "");

	// Parse tags
	let tags: string[] = [];
	if (post.tags) {
		try {
			tags = JSON.parse(post.tags as string);
		} catch {
			tags = [];
		}
	}

	// Parse and process gutter content
	let gutterContent: GutterItem[] = [];
	if (post.gutter_content) {
		try {
			gutterContent = JSON.parse(post.gutter_content as string);
			gutterContent = gutterContent.map((item: GutterItem) => {
				if ((item.type === "comment" || item.type === "markdown") && item.content) {
					return {
						...item,
						content: renderMarkdown(item.content),
					};
				}
				return item;
			});
		} catch {
			gutterContent = [];
		}
	}

	// Safe date conversion — D1 timestamps may be stored as strings or non-numeric values.
	// new Date(NaN).toISOString() throws RangeError: Invalid time value, so guard each conversion.
	const safeDate = (value: unknown): string | undefined => {
		if (value == null) return undefined;
		const num = Number(value);
		if (!Number.isFinite(num)) return undefined;
		const d = new Date(num * 1000);
		return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
	};

	// Resolve blaze definition if post has a custom blaze
	let blazeDefinition: BlazeDefinition | null = null;
	if (post.blaze) {
		try {
			const bdRow = await db
				.prepare(
					`SELECT label, icon, color FROM blaze_definitions
					 WHERE slug = ? AND (tenant_id = ? OR tenant_id IS NULL)
					 ORDER BY tenant_id IS NOT NULL DESC
					 LIMIT 1`,
				)
				.bind(post.blaze, tenantId)
				.first<{ label: string; icon: string; color: string }>();
			if (bdRow) {
				blazeDefinition = { label: bdRow.label, icon: bdRow.icon, color: bdRow.color };
			}
		} catch {
			// Non-critical — blaze will use client-side fallback
		}
	}

	return {
		slug: post.slug as string,
		title: post.title as string,
		date: safeDate(post.published_at) ?? new Date().toISOString(),
		tags,
		description: (post.description as string) || "",
		content: processedHtml,
		headers,
		gutterContent,
		font: (post.font as string) || "default",
		author: authorName,
		featured_image: (post.featured_image as string) || undefined,
		created_at: safeDate(post.created_at),
		updated_at: safeDate(post.updated_at),
		blaze: (post.blaze as string) || null,
		blazeDefinition,
		spark_prompt: post.spark_prompt || null,
		firesideAssisted: post.fireside_assisted === 1,
		firesideTranscript: await loadTranscript(db, tenantId, post),
	};
}

/**
 * The conversation a post is allowed to show, or `null`.
 *
 * Two gates, both on the reader's side: the post carries the link (it was
 * accepted) and the session is public (the writer opted in). Off either one there
 * is no transcript, which is why the drawer can say "off by default" and mean it.
 *
 * A failure here is a disclosure, not the page: a post that cannot say how it was
 * written is still a post, so this degrades to the marker alone and says so in the
 * log rather than turning a reader away.
 */
async function loadTranscript(
	db: D1Database,
	tenantId: string,
	post: PostRecord,
): Promise<PublicTranscript | null> {
	const sessionId = post.fireside_session_id;
	if (post.fireside_assisted !== 1 || !sessionId) return null;

	try {
		// Tenant-scoped on the session too: the post's link is not a capability, and a
		// row from another grove must read as absence, not as a shared conversation.
		const session = await db
			.prepare(
				`SELECT status, transcript_public, transcript_published_at
				   FROM fireside_sessions
				  WHERE id = ? AND tenant_id = ?`,
			)
			.bind(sessionId, tenantId)
			.first<{
				status: string;
				transcript_public: number;
				transcript_published_at: number | null;
			}>();

		if (!session || session.transcript_public !== 1) return null;

		const messages = await listMessages(db, tenantId, sessionId);
		if (messages.length === 0) return null;

		return {
			publishedAt: session.transcript_published_at,
			entries: buildTranscript(messages, { accepted: session.status === "accepted" }),
		};
	} catch (err) {
		console.error(`[garden/${post.slug}] FIRESIDE_TRANSCRIPT_FAILED`, {
			tenantId,
			error: err instanceof Error ? err.message : String(err),
		});
		return null;
	}
}

/**
 * The session a post points at, if this grove's post points at one.
 *
 * Read for the owner only, and only on beta: it exists so the writer's switch can
 * name the session the route needs, without ever putting a session id in the
 * payload every reader shares.
 */
async function readTranscriptSwitch(
	db: D1Database,
	tenantId: string,
	slug: string,
): Promise<TranscriptSwitch | null> {
	try {
		const row = await db
			.prepare(
				`SELECT s.id, s.transcript_public
				   FROM posts p
				   JOIN fireside_sessions s ON s.id = p.fireside_session_id
				  WHERE p.tenant_id = ? AND p.slug = ? AND s.tenant_id = ?`,
			)
			.bind(tenantId, slug, tenantId)
			.first<{ id: string; transcript_public: number }>();

		if (!row) return null;
		return { sessionId: row.id, transcriptPublic: row.transcript_public === 1 };
	} catch (err) {
		// A pre-migration database, or a post with no session: no switch, no page error.
		console.error(`[garden/${slug}] FIRESIDE_SWITCH_FAILED`, {
			tenantId,
			error: err instanceof Error ? err.message : String(err),
		});
		return null;
	}
}
