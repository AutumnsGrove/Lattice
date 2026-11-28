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
