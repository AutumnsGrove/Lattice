import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";

/**
 * Miniflare's R2 is real enough to test against, but multipart is the one part
 * of the API people assume is missing. It isn't — and the export depends on it,
 * so this asserts it rather than discovering it halfway through a suite.
 */
describe("R2 multipart in the local runtime", () => {
	it("creates, uploads, completes, and reads back an object", async () => {
		const upload = await env.EXPORTS_BUCKET.createMultipartUpload("probe/object.bin");

		const partOne = new Uint8Array(8 * 1024 * 1024).fill(7);
		const partTwo = new Uint8Array(1024).fill(9);

		const a = await upload.uploadPart(1, partOne);
		const b = await upload.uploadPart(2, partTwo);
		await upload.complete([a, b]);

		const stored = await env.EXPORTS_BUCKET.get("probe/object.bin");
		expect(stored).not.toBeNull();
		expect(stored!.size).toBe(partOne.byteLength + partTwo.byteLength);

		const bytes = new Uint8Array(await stored!.arrayBuffer());
		expect(bytes[0]).toBe(7);
		expect(bytes.at(-1)).toBe(9);
	});

	it("aborts cleanly", async () => {
		const upload = await env.EXPORTS_BUCKET.createMultipartUpload("probe/aborted.bin");
		await upload.uploadPart(1, new Uint8Array(5 * 1024 * 1024));
		await upload.abort();

		expect(await env.EXPORTS_BUCKET.head("probe/aborted.bin")).toBeNull();
	});
});

describe("completing an upload twice", () => {
	it("treats the second complete as success when the archive is already there", async () => {
		const { completeArchive } = await import("../../src/archive");
		const key = "probe/twice.zip";

		const upload = await env.EXPORTS_BUCKET.createMultipartUpload(key);
		const part = await upload.uploadPart(1, new Uint8Array(1024).fill(3));
		const parts = [{ partNumber: part.partNumber, etag: part.etag }];

		const first = await completeArchive(env.EXPORTS_BUCKET, key, upload.uploadId, parts);
		expect(first?.size).toBe(1024);

		// What a retried Workflow step does: complete() throws, but the object is
		// exactly where it should be, so the export is not a failure.
		const second = await completeArchive(env.EXPORTS_BUCKET, key, upload.uploadId, parts);
		expect(second?.size).toBe(1024);
	});

	it("still fails when the object is genuinely missing", async () => {
		const { completeArchive } = await import("../../src/archive");

		await expect(
			completeArchive(env.EXPORTS_BUCKET, "probe/never-uploaded.zip", "no-such-upload", []),
		).rejects.toThrow();
	});
});
