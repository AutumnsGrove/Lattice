import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { Archiver } from "../../src/archive";
import { PART_SIZE_BYTES } from "../../src/limits";

/**
 * A stand-in for `R2MultipartUpload` that keeps what it was given, so the test
 * can assert on part sizes and reassemble the archive.
 */
class FakeUpload {
	parts: { partNumber: number; bytes: Uint8Array }[] = [];

	async uploadPart(partNumber: number, value: Uint8Array) {
		this.parts.push({ partNumber, bytes: value });
		return { partNumber, etag: `etag-${partNumber}` };
	}

	bytes(): Uint8Array {
		const total = this.parts.reduce((sum, p) => sum + p.bytes.byteLength, 0);
		const out = new Uint8Array(total);
		let offset = 0;
		for (const part of this.parts) {
			out.set(part.bytes, offset);
			offset += part.bytes.byteLength;
		}
		return out;
	}
}

function streamOf(bytes: Uint8Array, chunk = 512 * 1024): ReadableStream<Uint8Array> {
	let offset = 0;
	return new ReadableStream({
		pull(controller) {
			if (offset >= bytes.byteLength) {
				controller.close();
				return;
			}
			const end = Math.min(offset + chunk, bytes.byteLength);
			controller.enqueue(bytes.subarray(offset, end));
			offset = end;
		},
	});
}

describe("Archiver", () => {
	it("produces a zip that opens, with every entry present", async () => {
		const upload = new FakeUpload();
		const archiver = new Archiver(upload as unknown as R2MultipartUpload);

		await archiver.addText("README.md", "# hello");
		await archiver.addText("posts/one.md", "---\ntitle: One\n---\n\nbody");
		await archiver.addStream("images/photo.jpg", streamOf(new Uint8Array([1, 2, 3, 4, 5])));

		const result = await archiver.close();
		const zip = unzipSync(upload.bytes());

		expect(Object.keys(zip).sort()).toEqual(["README.md", "images/photo.jpg", "posts/one.md"]);
		expect(new TextDecoder().decode(zip["README.md"])).toBe("# hello");
		expect(new TextDecoder().decode(zip["images/photo.jpg"])).not.toBe("");
		expect(result.parts).toHaveLength(1);
		expect(result.bytes).toBe(upload.bytes().byteLength);
	});

	it("keeps every part but the last at exactly 8 MiB", async () => {
		const big = new Uint8Array(PART_SIZE_BYTES + 1024 * 1024);
		for (let i = 0; i < big.length; i += 4096) big[i] = i % 251;

		const upload = new FakeUpload();
		const archiver = new Archiver(upload as unknown as R2MultipartUpload);
		await archiver.addStream("images/big.bin", streamOf(big));
		const result = await archiver.close();

		expect(upload.parts.length).toBeGreaterThan(1);
		for (const part of upload.parts.slice(0, -1)) {
			expect(part.bytes.byteLength).toBe(PART_SIZE_BYTES);
		}
		expect(upload.parts.at(-1)!.bytes.byteLength).toBeLessThanOrEqual(PART_SIZE_BYTES);
		expect(result.parts.map((p) => p.partNumber)).toEqual(upload.parts.map((_, i) => i + 1));
	});

	it("reassembles to a valid archive across part boundaries", async () => {
		const payload = new Uint8Array(PART_SIZE_BYTES + 333);
		for (let i = 0; i < payload.length; i += 1024) payload[i] = (i * 7) % 256;

		const upload = new FakeUpload();
		const archiver = new Archiver(upload as unknown as R2MultipartUpload);
		await archiver.addText("manifest.json", '{"format_version":4}');
		await archiver.addStream("images/payload.bin", streamOf(payload, 64 * 1024));
		await archiver.close();

		const zip = unzipSync(upload.bytes());
		expect(new TextDecoder().decode(zip["manifest.json"])).toContain("format_version");
		// The stored entry must survive being split across two parts.
		expect(zip["images/payload.bin"].byteLength).toBe(payload.byteLength);
		expect(zip["images/payload.bin"][PART_SIZE_BYTES + 8]).toBe(payload[PART_SIZE_BYTES + 8]);
	});
});
