/**
 * Export V4 — the archive writer
 *
 * Streams files into a zip and out to R2 as parts, without ever holding the
 * archive. This is the piece that makes "500 posts and 2 GB of images" a
 * sentence rather than a wish:
 *
 *   R2 body ─▶ 1 MiB chunk ─▶ fflate entry ─▶ tail buffer ─▶ uploadPart (8 MiB)
 *
 * Peak memory is one chunk plus at most one part — around 10 MB, whatever the
 * export's size. The old path built the whole zip with `zipSync()` into a
 * Durable Object value, which is why it never finished on a real blog.
 *
 * Part discipline: R2 requires every part except the last to be the same size,
 * so the tail buffer accumulates until it holds *exactly* PART_SIZE_BYTES and
 * only then uploads. The final flush is allowed to be short.
 */

import { Zip, ZipPassThrough, ZipDeflate, strToU8 } from "fflate";
import { PART_SIZE_BYTES } from "./limits";

/**
 * Finish a multipart upload, tolerating the second call.
 *
 * A Workflow step can run twice: `complete()` may succeed and then the D1 write
 * after it throws, so the retry calls `complete()` on an upload that is already
 * finished — which errors. If the object is there, the work is done; only a
 * missing object is a real failure.
 */
export async function completeArchive(
	bucket: R2Bucket,
	r2Key: string,
	uploadId: string,
	parts: { partNumber: number; etag: string }[],
): Promise<R2Object | null> {
	try {
		await bucket.resumeMultipartUpload(r2Key, uploadId).complete(parts);
	} catch (err) {
		const existing = await bucket.head(r2Key);
		if (!existing) throw err;
		// Already completed by the previous attempt.
		return existing;
	}

	return await bucket.head(r2Key);
}

export interface ArchiveParts {
	parts: { partNumber: number; etag: string }[];
	bytes: number;
}

export class Archiver {
	private readonly zip: Zip;
	private pending: Uint8Array[] = [];
	private tailChunks: Uint8Array[] = [];
	private tailBytes = 0;
	private parts: { partNumber: number; etag: string }[] = [];
	private partNumber = 0;
	private bytes = 0;
	private zipError: Error | null = null;

	constructor(
		private readonly upload: R2MultipartUpload,
		private readonly onPart?: (info: { parts: number; bytes: number }) => void | Promise<void>,
	) {
		// fflate's callback is synchronous, so chunks are queued here and drained
		// by the async methods below. The copy is deliberate: fflate reuses buffers.
		this.zip = new Zip((error, chunk) => {
			if (error) {
				this.zipError = error instanceof Error ? error : new Error(String(error));
				return;
			}
			if (chunk && chunk.length > 0) this.pending.push(new Uint8Array(chunk));
		});
	}

	/** Add a text entry. Posts and pages are Markdown, so this compresses well. */
	async addText(path: string, text: string): Promise<void> {
		const entry = new ZipDeflate(path, { level: 6 });
		this.zip.add(entry);
		entry.push(strToU8(text), true);
		await this.drain();
	}

	/**
	 * Add a binary entry from a stream — an R2 object body. Stored, not deflated:
	 * images are already compressed, and re-deflating them costs CPU for nothing.
	 */
	async addStream(path: string, body: ReadableStream<Uint8Array>): Promise<number> {
		const entry = new ZipPassThrough(path);
		this.zip.add(entry);

		const reader = body.getReader();
		let size = 0;

		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				size += value.byteLength;
				entry.push(value, false);
				await this.drain();
			}
		} finally {
			reader.releaseLock();
		}

		entry.push(new Uint8Array(0), true);
		await this.drain();
		return size;
	}

	/** Finish the zip and flush the last (possibly short) part. */
	async close(): Promise<ArchiveParts> {
		this.zip.end();
		await this.drain();
		await this.flushTail();
		return { parts: this.parts, bytes: this.bytes };
	}

	private async drain(): Promise<void> {
		if (this.zipError) throw this.zipError;

		while (this.pending.length > 0) {
			const chunk = this.pending.shift() as Uint8Array;
			this.tailChunks.push(chunk);
			this.tailBytes += chunk.byteLength;

			while (this.tailBytes >= PART_SIZE_BYTES) {
				await this.uploadFullPart();
			}
		}
	}

	/** Take exactly PART_SIZE_BYTES out of the tail and upload it. */
	private async uploadFullPart(): Promise<void> {
		const part = new Uint8Array(PART_SIZE_BYTES);
		let offset = 0;

		while (offset < PART_SIZE_BYTES) {
			const chunk = this.tailChunks[0];
			const needed = PART_SIZE_BYTES - offset;

			if (chunk.byteLength <= needed) {
				part.set(chunk, offset);
				offset += chunk.byteLength;
				this.tailChunks.shift();
				this.tailBytes -= chunk.byteLength;
			} else {
				part.set(chunk.subarray(0, needed), offset);
				this.tailChunks[0] = chunk.subarray(needed);
				this.tailBytes -= needed;
				offset = PART_SIZE_BYTES;
			}
		}

		await this.uploadPart(part);
	}

	private async flushTail(): Promise<void> {
		if (this.tailBytes === 0) return;

		const part = new Uint8Array(this.tailBytes);
		let offset = 0;
		for (const chunk of this.tailChunks) {
			part.set(chunk, offset);
			offset += chunk.byteLength;
		}
		this.tailChunks = [];
		this.tailBytes = 0;

		await this.uploadPart(part);
	}

	private async uploadPart(part: Uint8Array): Promise<void> {
		if (this.zipError) throw this.zipError;

		this.partNumber += 1;
		// A short part is only legal as the last one; `flushTail` is the only
		// caller that can produce one, and it runs after `zip.end()`.
		const uploaded = await this.upload.uploadPart(this.partNumber, part);
		this.parts.push({ partNumber: uploaded.partNumber, etag: uploaded.etag });
		this.bytes += part.byteLength;

		await this.onPart?.({ parts: this.parts.length, bytes: this.bytes });
	}
}
