import { error } from "@sveltejs/kit";
import { validateUUID } from "@autumnsgrove/lattice/utils/validation";
import type { PageServerLoad } from "./$types";
import { env as cloudflareEnv } from "cloudflare:workers";

/**
 * One export, on its own page.
 *
 * This is what the ready email links to. A URL that answers with a zip depends
 * on the browser treating the click as a real top-level navigation, and mail
 * clients with a link preview or an overlay do not — clicking the file URL
 * there renders nothing and downloads nothing (#1884, seen in the wild). A page
 * with a button gives every client the same, ordinary thing to open, and the
 * download happens from a page the way it always has.
 *
 * The row is read from the database aspen trusts, scoped by tenant. `get` from
 * R2 stays in `/api/export/[id]/download`, which re-checks the session — this
 * page never holds the bytes.
 *
 * The Arbor layout has already proved the session and the tenant ownership, so
 * what is left here is: does this export belong to this site?
 */

interface ExportRow {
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
	notified_at: number | null;
	notification_error: string | null;
	created_at: number;
	updated_at: number | null;
	completed_at: number | null;
	expires_at: number | null;
}

const ACTIVE_PHASES = ["pending", "querying", "assembling", "uploading", "notifying"];

export const load: PageServerLoad = async ({ params, locals, platform }) => {
	if (!cloudflareEnv.DB) {
		throw error(500, "Database is not available");
	}

	if (!locals.tenantId) {
		throw error(400, "Tenant context is required");
	}

	// A malformed id cannot be an export this site owns, so it is a 404 rather
	// than a validation error: the Wanderer followed a link, they did not type it.
	if (!validateUUID(params.id)) {
		throw error(404, "Export not found");
	}

	const row = await cloudflareEnv.DB.prepare(
		`SELECT id, status, progress, items_done, items_kind, include_images, delivery_method,
		        file_size_bytes, item_counts, error_message, notified_at, notification_error,
		        created_at, updated_at, completed_at, expires_at
		   FROM storage_exports
		  WHERE id = ? AND tenant_id = ?`,
	)
		.bind(params.id, locals.tenantId)
		.first<ExportRow>();

	if (!row) {
		throw error(404, "Export not found");
	}

	let itemCounts: { posts: number; pages: number; images: number } | null = null;
	if (row.item_counts) {
		try {
			itemCounts = JSON.parse(row.item_counts);
		} catch {
			// A malformed count must not stop the download. The archive is still real.
			itemCounts = null;
		}
	}

	const now = Math.floor(Date.now() / 1000);
	const expired = row.status === "complete" && !!row.expires_at && row.expires_at < now;

	return {
		export: {
			id: row.id,
			status: expired ? "expired" : row.status,
			progress: row.progress,
			itemsDone: row.items_done ?? 0,
			itemsKind: row.items_kind,
			includeImages: row.include_images === 1,
			deliveryMethod: row.delivery_method,
			fileSize: row.file_size_bytes,
			itemCounts,
			error: row.error_message,
			// The email is a courtesy and the archive is the product, so a failed send
			// never changes `status`. These two are what let the page stop promising
			// an email that is not coming (#1883).
			notifiedAt: row.notified_at ? new Date(row.notified_at * 1000).toISOString() : null,
			notificationError: row.notification_error,
			stalled:
				ACTIVE_PHASES.includes(row.status) && now - (row.updated_at ?? row.created_at) > 5 * 60,
			createdAt: new Date(row.created_at * 1000).toISOString(),
			completedAt: row.completed_at ? new Date(row.completed_at * 1000).toISOString() : null,
			expiresAt: row.expires_at ? new Date(row.expires_at * 1000).toISOString() : null,
		},
	};
};
