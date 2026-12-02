/**
 * Export V4 — the workflow
 *
 * Four steps. Every one is checkpointed, so a Worker restart, a deploy, or an
 * eviction resumes from the last completed step instead of starting over — which
 * is the whole reason the Durable Object version never finished.
 *
 *   catalog  → assemble  → finalize  → notify
 *
 * `assemble` is deliberately one step, not one per file batch. Per-batch
 * checkpointing would force the zip's tail buffer to survive between steps
 * (R2 requires equal-sized parts, so a batch cannot end mid-part without
 * carrying bytes forward). One step keeps peak memory at ~10 MB and lets a
 * failed retry start clean with a fresh multipart upload. What is lost is
 * resumability inside the archive: a 2 GB export re-copies in minutes, and the
 * alternative was machinery for a blog that does not exist yet.
 */

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { createZephyrClient } from "@autumnsgrove/lattice/zephyr";
import { sendAs } from "@autumnsgrove/lattice/platform/config";
import { getExportReadyEmail } from "@autumnsgrove/lattice/email";

import type { ArchiveResult, Catalog, Env, ExportParams } from "./types";
import { buildCatalog, ExportTooLarge, sanitizePathSegment } from "./catalog";
import { Archiver, completeArchive } from "./archive";
import { classifyCompletionMiss } from "./completion";
import {
	buildContentIndex,
	buildManifest,
	buildPageMarkdown,
	buildPostMarkdown,
	buildReadme,
	formatBytes,
	imagePath,
	docPath,
	type ItemCounts,
	type PageRecord,
	type PostRecord,
} from "./content";
import { EXPIRY_DAYS, PROGRESS_EVERY_ITEMS } from "./limits";
import {
	completeExport,
	failExport,
	getExport,
	nowSeconds,
	recordNotification,
	recordUpload,
	reportProgress,
} from "./rows";

export class ExportWorkflow extends WorkflowEntrypoint<Env, ExportParams> {
	async run(event: WorkflowEvent<ExportParams>, step: WorkflowStep): Promise<ArchiveResult> {
		const params = event.payload;

		try {
			const catalog = await step.do(
				"catalog",
				{ retries: { limit: 3, delay: "5 seconds" }, timeout: "2 minutes" },
				async () => {
					try {
						return await buildCatalog(this.env.DB, {
							tenantId: params.tenantId,
							includeImages: params.includeImages,
						});
					} catch (err) {
						// Too large is a decision, not a hiccup. Retrying it three times
						// just makes the Wanderer wait to be told the same thing.
						if (err instanceof ExportTooLarge) throw new NonRetryableError(err.message);
						throw err;
					}
				},
			);

			await step.do("mark-assembling", async () => {
				await reportProgress(this.env.DB, params.exportId, {
					status: "assembling",
					progress: 5,
					itemsDone: 0,
					itemsKind: catalog.totals.images > 0 ? "images" : "posts",
				});
			});

			const archive = await step.do(
				"assemble",
				{ timeout: "30 minutes", retries: { limit: 2, delay: "5 seconds" } },
				() => this.assemble(params, catalog),
			);

			const result = await step.do("finalize", async () => {
				await this.finalize(params, archive);
				return archive;
			});

			// `sendReadyEmail` cannot throw — every path inside it is caught and written
			// to the row — so this step's retry budget is unreachable either way. It
			// declares none rather than pretending: a retry here would only re-send an
			// email, and exhausting retries would fail an export whose archive is fine.
			await step.do("notify", () => sendReadyEmail(this.env, params, result));

			return result;
		} catch (err) {
			// Whatever went wrong, the row must say so with the real reason. A row
			// stuck in `assembling` with progress 0 is what used to pass for failure.
			await this.abortInFlight(params);
			await failExport(this.env.DB, params.exportId, messageOf(err));
			throw err;
		}
	}

	// ════════════════════════════════════════════════════════════════════
	// assemble — the archive
	// ════════════════════════════════════════════════════════════════════

	private async assemble(params: ExportParams, catalog: Catalog): Promise<ArchiveResult> {
		// A retry creates a fresh multipart upload, and `recordUpload` overwrites
		// the id — so the previous attempt's upload would be untracked, un-abortable
		// and invisible until R2's seven-day sweep. Close it first.
		await this.abortInFlight(params);

		const r2Key = archiveKey(params);
		const upload = await this.env.EXPORTS_BUCKET.createMultipartUpload(r2Key, {
			httpMetadata: { contentType: "application/zip" },
		});
		await recordUpload(this.env.DB, params.exportId, upload.uploadId, r2Key, "assembling");

		const skipped: string[] = [];
		const counts: ItemCounts = { posts: 0, pages: 0, images: 0 };
		const totalItems = catalog.totals.posts + catalog.totals.pages + catalog.totals.images;
		let done = 0;
		let lastReported = 0;
		let currentKind: "posts" | "pages" | "images" =
			catalog.totals.posts > 0 ? "posts" : catalog.totals.pages > 0 ? "pages" : "images";

		const report = async (kind: "posts" | "pages" | "images") => {
			currentKind = kind;
			done += 1;
			if (done - lastReported < PROGRESS_EVERY_ITEMS && done !== totalItems) return;
			lastReported = done;
			const share = totalItems === 0 ? 1 : done / totalItems;
			await reportProgress(this.env.DB, params.exportId, {
				status: "assembling",
				progress: 5 + share * 85,
				itemsDone: done,
				itemsKind: kind,
			});
		};

		const archiver = new Archiver(upload, async () => {
			// A part boundary is a cheap, honest moment to say how much is packed.
			await reportProgress(this.env.DB, params.exportId, {
				status: "assembling",
				progress: 5 + (totalItems === 0 ? 85 : (done / totalItems) * 85),
				itemsDone: done,
				itemsKind: currentKind,
			});
		});

		// Descriptors first: they describe the archive, and are cheap to write.
		await archiver.addText(
			"manifest.json",
			buildManifest({
				username: params.username,
				mode: params.mode,
				includeImages: params.includeImages,
				counts: catalog.totals,
			}),
		);
		await archiver.addText(
			"content-index.json",
			buildContentIndex(
				catalog.posts.map((p) => ({
					slug: p.slug,
					title: p.title,
					tags: p.tags,
					status: p.status,
					publishedAt: p.publishedAt,
				})),
				catalog.pages.map((p) => ({ slug: p.slug, title: p.title, type: p.type })),
			),
		);

		// Featured images should point at the archived copy, not a CDN URL that
		// will outlive the export.
		const mediaByReference = new Map<string, string>();
		for (const media of catalog.media) {
			const path = imagePath(media.filename);
			mediaByReference.set(media.r2Key, path);
			if (media.cdnUrl) mediaByReference.set(media.cdnUrl, path);
		}
		const resolveImage = (reference: string) => mediaByReference.get(reference) ?? null;

		// Posts — read one at a time, so a deleted post simply isn't there.
		for (const entry of catalog.posts) {
			const post = await this.env.DB.prepare(
				`SELECT id, slug, title, description, markdown_content, tags, status,
				        featured_image, published_at, created_at, updated_at
				 FROM posts WHERE id = ? AND tenant_id = ?`,
			)
				.bind(entry.id, params.tenantId)
				.first<PostRecord>();

			if (!post) {
				skipped.push(docPath("posts", entry.slug));
			} else {
				await archiver.addText(docPath("posts", post.slug), buildPostMarkdown(post, resolveImage));
				counts.posts += 1;
			}
			await report("posts");
		}

		// Pages.
		for (const entry of catalog.pages) {
			const page = await this.env.DB.prepare(
				`SELECT id, slug, title, description, markdown_content, type, created_at, updated_at
				 FROM pages WHERE id = ? AND tenant_id = ?`,
			)
				.bind(entry.id, params.tenantId)
				.first<PageRecord>();

			if (!page) {
				skipped.push(docPath("pages", entry.slug));
			} else {
				await archiver.addText(docPath("pages", page.slug), buildPageMarkdown(page));
				counts.pages += 1;
			}
			await report("pages");
		}

		// Images — the originals, streamed. A missing object is recorded, never fatal.
		for (const media of catalog.media) {
			const path = imagePath(media.filename);
			const object = await this.env.IMAGES.get(media.r2Key);

			if (!object?.body) {
				skipped.push(path);
			} else {
				await archiver.addStream(path, object.body);
				counts.images += 1;
			}
			await report("images");
		}

		// Last, because it names what could not be included.
		await archiver.addText(
			"README.md",
			buildReadme({
				username: params.username,
				counts,
				skipped,
				includeImages: params.includeImages,
			}),
		);

		const { parts, bytes } = await archiver.close();

		await reportProgress(this.env.DB, params.exportId, {
			status: "uploading",
			progress: 95,
			itemsDone: totalItems,
		});

		return { r2Key, uploadId: upload.uploadId, bytes, parts, itemCounts: counts, skipped };
	}

	// ════════════════════════════════════════════════════════════════════
	// finalize — complete the multipart, record the result
	// ════════════════════════════════════════════════════════════════════

	private async finalize(params: ExportParams, archive: ArchiveResult): Promise<void> {
		// Idempotent on purpose: a retried step must not turn a finished archive
		// into a failed export.
		const stored = await completeArchive(
			this.env.EXPORTS_BUCKET,
			archive.r2Key,
			archive.uploadId,
			archive.parts,
		);
		const recorded = await completeExport(this.env.DB, params.exportId, {
			r2Key: archive.r2Key,
			bytes: stored?.size ?? archive.bytes,
			itemCounts: archive.itemCounts,
			skipped: archive.skipped,
		});

		if (recorded) return;

		// The write matched no live row. That is either a cancel landing during the
		// last part, or this step running twice after its own D1 write already
		// succeeded — and the two need opposite treatment. Deleting on the second
		// would leave a `complete` export with nothing to download.
		const row = await getExport(this.env.DB, params.exportId);

		const miss = classifyCompletionMiss(row, archive.r2Key);

		if (miss === "already-complete") {
			// Our own earlier attempt finished. The archive is the one the row names.
			return;
		}

		await this.env.EXPORTS_BUCKET.delete(archive.r2Key);

		if (miss === "cancelled") {
			throw new NonRetryableError("Export was cancelled before it finished");
		}

		throw new NonRetryableError(
			`Export was closed before it finished (status: ${row?.status ?? "row missing"})`,
		);
	}

	// ════════════════════════════════════════════════════════════════════
	// cleanup
	// ════════════════════════════════════════════════════════════════════

	/**
	 * Abort whatever multipart upload the row knows about. Called on failure,
	 * and by the cancel route before it terminates the instance — terminating a
	 * workflow does not run its `catch`, so the abort has to be reachable from
	 * outside too.
	 */
	private async abortInFlight(params: ExportParams): Promise<void> {
		try {
			const row = await this.env.DB.prepare(
				`SELECT r2_key, upload_id FROM storage_exports WHERE id = ?`,
			)
				.bind(params.exportId)
				.first<{ r2_key: string | null; upload_id: string | null }>();

			// No key means the upload never started; nothing to abort.
			if (!row?.upload_id || !row?.r2_key) return;

			await this.env.EXPORTS_BUCKET.resumeMultipartUpload(row.r2_key, row.upload_id).abort();
		} catch (err) {
			// Already completed, already aborted, or the object is gone. Nothing to do.
			console.warn("export: abort skipped", {
				exportId: params.exportId,
				message: messageOf(err),
			});
		}
	}
}

/** `exports/{tenant}/{export}/grove-export-{site}-{YYYY-MM-DD}.zip` */
export function archiveKey(params: ExportParams): string {
	const site = sanitizePathSegment(params.username) || "grove";
	const date = new Date().toISOString().split("T")[0];
	return `exports/${params.tenantId}/${params.exportId}/grove-export-${site}-${date}.zip`;
}

export function messageOf(err: unknown): string {
	if (err instanceof Error) return err.message;
	return String(err);
}

// ════════════════════════════════════════════════════════════════════════
// notify — courtesy, not a gate
// ════════════════════════════════════════════════════════════════════════

/**
 * Send the ready email, and record what happened to it.
 *
 * Resolves on every path: the archive is the product, and the email is a courtesy
 * that must never be able to fail a finished export (#1883).
 *
 * Module-level rather than a private method because the case that matters most —
 * a `ZEPHYR` binding with no key — needs an `Env` a workflow test cannot build.
 * A function that takes the env can be handed one.
 */
export async function sendReadyEmail(
	env: Env,
	params: ExportParams,
	archive: ArchiveResult,
): Promise<void> {
	if (params.deliveryMethod !== "email") return;

	// Everything that can fail lives inside this `try`, including the client.
	// `createZephyrClient` now throws when a binding has no key — the very
	// misconfiguration this change exists for — and a throw here would escape
	// the step, exhaust its retries, and fail an export whose archive is fine.
	// The courtesy must not be able to do that: it records the reason instead.
	try {
		const zephyr = createZephyrClient(env);
		// The link opens the export's own page, and the download button is on it.
		// Pointing an email straight at the zip works only as well as the mail
		// client's link handling (#1884).
		const email = getExportReadyEmail({
			name: params.username,
			exportUrl: `https://${params.username}.grove.place/arbor/export/${params.exportId}`,
			itemCounts: archive.itemCounts,
			fileSize: formatBytes(archive.bytes),
			expiresAt: new Date(Date.now() + EXPIRY_DAYS * 24 * 60 * 60 * 1000)
				.toISOString()
				.split("T")[0],
		});

		const response = await zephyr.sendRaw({
			to: params.userEmail,
			...sendAs("support"),
			subject: email.subject,
			html: email.html,
			text: email.text,
			tenant: params.username,
			idempotencyKey: `export-ready-${params.exportId}`,
		});

		if (response.success) {
			await recordNotification(env.DB, params.exportId, { sentAt: nowSeconds() });
			return;
		}

		const reason = response.errorMessage || response.errorCode || "no reason given";
		console.warn("export: email not sent", {
			exportId: params.exportId,
			errorCode: response.errorCode,
			errorMessage: response.errorMessage,
		});
		await recordNotification(env.DB, params.exportId, {
			error: `The email provider refused it: ${reason}`,
		});
	} catch (err) {
		const message = messageOf(err);
		console.warn("export: email threw", { exportId: params.exportId, message });
		await recordNotification(env.DB, params.exportId, {
			error: `The email could not be sent: ${message}`,
		});
	}
}
