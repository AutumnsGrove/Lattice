/**
 * Grove Export Worker — entry point
 *
 * Internal only. aspen authenticates the Wanderer and verifies the tenant, then
 * calls this worker over a service binding; there is no public route and
 * `workers_dev = false`.
 *
 *   POST /exports            start an export (the id is generated here)
 *   GET  /exports/:id        the row, plus the workflow's own status
 *   POST /exports/:id/cancel terminate and abort the partial upload
 *
 * Every response is JSON. Errors come from the engine's Signpost catalog
 * (`API_ERRORS`) so a Wanderer sees one sentence in the app's own voice instead
 * of a status code with a stack behind it.
 */

import { API_ERRORS } from "@autumnsgrove/lattice/errors";
import type { Env, ExportParams, ExportRow } from "./types";
import { STALLED_AFTER_SECONDS } from "./limits";
import { ActiveExportExists, cancelExport, createExport, getExport } from "./rows";

/**
 * The workflow class must be exported from the entry module — that is how
 * Wrangler finds the `ExportWorkflow` the `[[workflows]]` binding names.
 */
export { ExportWorkflow } from "./workflow";

/** The audience this worker accepts. Everything else is a 404, not a 403. */
const ACCEPTED_MODES = ["blog"] as const;

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;

		if (request.method === "GET" && path === "/") {
			return Response.json({ service: "grove-export", ok: true });
		}

		if (request.method === "POST" && path === "/exports") {
			return startExport(request, env);
		}

		const match = path.match(/^\/exports\/([A-Za-z0-9-]+)(\/cancel)?$/);
		if (match) {
			const [, id, cancel] = match;
			if (cancel && request.method === "POST") return cancelExportRoute(env, id);
			if (!cancel && request.method === "GET") return readExport(env, id);
		}

		return Response.json({ error: "Not found" }, { status: 404 });
	},
} satisfies ExportedHandler<Env>;

/**
 * Start an export.
 *
 * The client sends only what it is choosing between (images, delivery). Identity
 * — tenant, email, subdomain — is whatever aspen verified, never what a request
 * body claims.
 */
async function startExport(request: Request, env: Env): Promise<Response> {
	let body: {
		tenantId?: string;
		userEmail?: string;
		username?: string;
		mode?: string;
		includeImages?: boolean;
		deliveryMethod?: string;
	};

	try {
		body = await request.json();
	} catch {
		return errorResponse(400, API_ERRORS.INVALID_REQUEST_BODY);
	}

	const { tenantId, userEmail, username } = body;

	if (!tenantId || !userEmail || !username) {
		return errorResponse(
			400,
			API_ERRORS.VALIDATION_FAILED,
			"tenantId, userEmail and username are required",
		);
	}

	const mode = body.mode ?? "blog";
	if (!ACCEPTED_MODES.includes(mode as (typeof ACCEPTED_MODES)[number])) {
		// Refused, never silently downgraded: a row that says `all` while the zip
		// holds no files is the same lie as "complete" with dropped images.
		return errorResponse(
			400,
			API_ERRORS.VALIDATION_FAILED,
			"mode=files refused: Amber has no writers yet",
			"Stored files cannot be exported yet — only blog content is available.",
		);
	}

	const deliveryMethod = body.deliveryMethod === "download" ? "download" : "email";
	const includeImages = body.includeImages !== false;

	const params: ExportParams = {
		exportId: crypto.randomUUID(),
		tenantId,
		userEmail,
		username,
		mode: "blog",
		includeImages,
		deliveryMethod,
	};

	try {
		await createExport(env.DB, params);
	} catch (err) {
		if (err instanceof ActiveExportExists) {
			const active = await env.DB.prepare(
				`SELECT id FROM storage_exports
         WHERE tenant_id = ? AND status IN ('pending','querying','assembling','uploading','notifying')`,
			)
				.bind(tenantId)
				.first<{ id: string }>();

			return Response.json(
				{ ...buildError(API_ERRORS.EXPORT_IN_PROGRESS), exportId: active?.id ?? null },
				{ status: 409 },
			);
		}
		throw err;
	}

	try {
		await env.EXPORT_WORKFLOW.create({ id: params.exportId, params });
	} catch (err) {
		// The row exists but nothing will advance it, so say so now rather than
		// leaving a progress bar to rot.
		await env.DB.prepare(
			`UPDATE storage_exports SET status = 'failed', error_message = ?, updated_at = ?
       WHERE id = ?`,
		)
			.bind(`Could not start the export workflow: ${messageOf(err)}`, now(), params.exportId)
			.run();

		return errorResponse(500, API_ERRORS.OPERATION_FAILED, "Could not start the export workflow");
	}

	return Response.json({ exportId: params.exportId, status: "pending" }, { status: 201 });
}

async function readExport(env: Env, id: string): Promise<Response> {
	const row = await getExport(env.DB, id);
	if (!row) return errorResponse(404, API_ERRORS.EXPORT_NOT_FOUND);

	const view = await describe(env, row);
	return Response.json(view);
}

/**
 * Cancel.
 *
 * Three things, in this order: terminate the workflow, abort the multipart
 * upload if one is live, then write `cancelled`. Terminate first because a
 * running step would otherwise write its own status back over ours; abort here
 * because terminating an instance does not run the workflow's `catch`.
 */
async function cancelExportRoute(env: Env, id: string): Promise<Response> {
	const row = await getExport(env.DB, id);
	if (!row) return errorResponse(404, API_ERRORS.EXPORT_NOT_FOUND);

	if (!isActive(row.status)) {
		return Response.json(
			{ success: false, message: `This export is already ${row.status}.` },
			{ status: 409 },
		);
	}

	try {
		const instance = await env.EXPORT_WORKFLOW.get(id);
		await instance.terminate();
	} catch (err) {
		console.warn("export: terminate skipped", { exportId: id, message: messageOf(err) });
	}

	if (row.upload_id && row.r2_key) {
		try {
			await env.EXPORTS_BUCKET.resumeMultipartUpload(row.r2_key, row.upload_id).abort();
		} catch (err) {
			console.warn("export: abort skipped", { exportId: id, message: messageOf(err) });
		}
	}

	const cancelled = await cancelExport(env.DB, id);

	if (!cancelled) {
		// It finished (or was already closed) between the check and the write. Report
		// the real status rather than claiming a cancel that did not happen.
		const current = await getExport(env.DB, id);
		return Response.json(
			{ success: false, message: `This export is already ${current?.status ?? "closed"}.` },
			{ status: 409 },
		);
	}

	return Response.json({ success: true, status: "cancelled" });
}

/**
 * The row plus the truth about the workflow.
 *
 * `stalled` is a report, not a verdict: an active row that has not moved for five
 * minutes is suspicious, and saying so is useful. Declaring it "timed out" — and
 * writing `failed` over a job that is still running — is what the old status
 * endpoint did.
 */
async function describe(env: Env, row: ExportRow) {
	let workflow: { status: string; error?: { name: string; message: string } | null } | null = null;

	try {
		const instance = await env.EXPORT_WORKFLOW.get(row.id);
		const status = await instance.status();
		workflow = { status: status.status, error: status.error ?? null };
	} catch {
		// Instance aged out of retention, or never existed. The row still answers.
		workflow = null;
	}

	const updatedAt = row.updated_at ?? row.created_at;
	const stalled = isActive(row.status) && now() - updatedAt > STALLED_AFTER_SECONDS;

	return {
		exportId: row.id,
		status: row.status,
		progress: row.progress,
		itemsDone: row.items_done,
		itemsKind: row.items_kind,
		itemCounts: parseJson(row.item_counts),
		skipped: parseJson<string[]>(row.skipped_images) ?? [],
		r2Key: row.r2_key,
		fileSizeBytes: row.file_size_bytes,
		errorMessage: row.error_message,
		// The ready email is a courtesy; whether it happened is a separate fact from
		// whether the export worked (#1883).
		notifiedAt: row.notified_at,
		notificationError: row.notification_error,
		expiresAt: row.expires_at,
		stalled,
		workflow,
	};
}

function isActive(status: string): boolean {
	return ["pending", "querying", "assembling", "uploading", "notifying"].includes(status);
}

function parseJson<T = unknown>(value: string | null): T | null {
	if (!value) return null;
	try {
		return JSON.parse(value) as T;
	} catch {
		return null;
	}
}

function buildError(definition: { code: string; category: string; userMessage: string }) {
	return {
		error: definition.userMessage,
		code: definition.code,
		category: definition.category,
	};
}

function errorResponse(
	status: number,
	definition: { code: string; category: string; userMessage: string; adminMessage?: string },
	detail?: string,
	/** Replaces the catalog's sentence when the refusal needs to explain itself. */
	message?: string,
): Response {
	if (detail) console.warn("export:", definition.code, detail);
	const body = message
		? { error: message, code: definition.code, category: definition.category }
		: buildError(definition);
	return Response.json(body, { status });
}

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function now(): number {
	return Math.floor(Date.now() / 1000);
}
