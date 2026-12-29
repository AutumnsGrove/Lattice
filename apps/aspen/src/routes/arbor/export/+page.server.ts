import { ARBOR_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import type { PageServerLoad } from "./$types";
import { env as cloudflareEnv } from "cloudflare:workers";

/** Statuses that mean a job is in flight; mirrors the worker's active set. */
const ACTIVE_PHASES = ["pending", "querying", "assembling", "uploading", "notifying"];

export const load: PageServerLoad = async ({ locals, platform, parent }) => {
	const parentData = await parent();

	if (!locals.tenantId) {
		throwGroveError(400, ARBOR_ERRORS.TENANT_CONTEXT_REQUIRED, "Arbor");
	}
	if (!cloudflareEnv.DB) {
		throwGroveError(500, ARBOR_ERRORS.DB_NOT_AVAILABLE, "Arbor");
	}

	// Fetch past exports, content counts, and storage size in parallel
	// Each query has its own error handler — one failing doesn't crash the page
	const [exportsResult, postCount, pageCount, mediaCount, storageResult] = await Promise.all([
		cloudflareEnv.DB.prepare(
			`SELECT id, status, progress, items_done, items_kind, include_images, delivery_method,
			        file_size_bytes, item_counts, error_message, created_at, updated_at,
			        completed_at, expires_at
       FROM storage_exports WHERE tenant_id = ?
       ORDER BY created_at DESC LIMIT 10`,
		)
			.bind(locals.tenantId)
			.all<{
				id: string;
				status: string;
				progress: number;
				items_done: number | null;
				items_kind: string | null;
				include_images: number;
				delivery_method: string;
				file_size_bytes: number | null;
				item_counts: string | null;
				error_message: string | null;
				created_at: number;
				updated_at: number | null;
				completed_at: number | null;
				expires_at: number | null;
			}>()
			.catch((e) => {
				console.error("[Export] Failed to load past exports:", e);
				return { results: [] as never[] };
			}),
		cloudflareEnv.DB.prepare("SELECT COUNT(*) as count FROM posts WHERE tenant_id = ?")
			.bind(locals.tenantId)
			.first<{ count: number }>()
			.catch((e) => {
				console.error("[Export] Failed to load post count:", e);
				return null;
			}),
		cloudflareEnv.DB.prepare("SELECT COUNT(*) as count FROM pages WHERE tenant_id = ?")
			.bind(locals.tenantId)
			.first<{ count: number }>()
			.catch((e) => {
				console.error("[Export] Failed to load page count:", e);
				return null;
			}),
		cloudflareEnv.DB.prepare("SELECT COUNT(*) as count FROM gallery_images WHERE tenant_id = ?")
			.bind(locals.tenantId)
			.first<{ count: number }>()
			.catch((e) => {
				console.error("[Export] Failed to load media count:", e);
				return null;
			}),
		cloudflareEnv.DB.prepare(
			"SELECT COALESCE(SUM(COALESCE(file_size, 0)), 0) as total_bytes FROM gallery_images WHERE tenant_id = ?",
		)
			.bind(locals.tenantId)
			.first<{ total_bytes: number }>()
			.catch(() => null),
	]);

	const now = Math.floor(Date.now() / 1000);
	const pastExports = (exportsResult.results || []).map((exp) => {
		// Safely parse item_counts JSON
		let itemCounts = null;
		if (exp.item_counts) {
			try {
				itemCounts = JSON.parse(exp.item_counts);
			} catch {
				// If JSON parsing fails, leave as null rather than exposing error
				itemCounts = null;
			}
		}

		return {
			id: exp.id,
			status:
				exp.status === "complete" && exp.expires_at && exp.expires_at < now
					? "expired"
					: exp.status,
			progress: exp.progress,
			itemsDone: exp.items_done ?? 0,
			itemsKind: exp.items_kind,
			// An active export that hasn't moved in five minutes is worth saying so
			// about — as a report, never as a verdict. See the status route.
			stalled:
				ACTIVE_PHASES.includes(exp.status) && now - (exp.updated_at ?? exp.created_at) > 5 * 60,
			includeImages: exp.include_images === 1,
			deliveryMethod: exp.delivery_method,
			fileSize: exp.file_size_bytes,
			itemCounts,
			error: exp.error_message,
			createdAt: new Date(exp.created_at * 1000).toISOString(),
			completedAt: exp.completed_at ? new Date(exp.completed_at * 1000).toISOString() : null,
			expiresAt: exp.expires_at ? new Date(exp.expires_at * 1000).toISOString() : null,
		};
	});

	// Find any active export (for resuming progress display)
	const activeExport = pastExports.find((e) => ACTIVE_PHASES.includes(e.status));

	return {
		...parentData,
		pastExports,
		activeExport: activeExport || null,
		counts: {
			posts: postCount?.count ?? 0,
			pages: pageCount?.count ?? 0,
			media: mediaCount?.count ?? 0,
		},
		estimatedImageSize: storageResult?.total_bytes ?? 0,
	};
};
