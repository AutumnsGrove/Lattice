/**
 * The post cache purge, and the reason its keys carry a generation.
 *
 * A purge that only deletes keys cannot stop a write that is already in flight:
 * a reader can miss, compute the *published* post, and land its `set` after the
 * unpublish deleted the key — and the post answers 200 at its public slug until
 * the TTL runs out. The purge therefore moves the tenant's generation, so a late
 * write lands under a generation nobody reads.
 *
 * The contract this file pins:
 *
 *   - the generation moves forward on every purge
 *   - the keys of the generation it moved past are the ones deleted
 *   - a reader that cannot read the generation is told so, and skips the cache
 *
 * `bloom-service` and Fireside both call this, which is why it is tested here
 * rather than through either caller.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@autumnsgrove/lattice/server/services/cache", () => ({
	del: vi.fn(async () => {}),
}));

import * as cache from "@autumnsgrove/lattice/server/services/cache";
import {
	invalidatePostCaches,
	postCacheKey,
	postListCacheKey,
	readPostCacheGeneration,
} from "./post-cache";

const TENANT = "tenant-abc";
const SLUG = "the-tea-shop";

const GENERATION_KEY = `garden:gen:${TENANT}`;

/**
 * A KV stand-in with the two calls this module makes. The real KV is eventually
 * consistent across colos; this is the single-colo view, which is what the
 * ordering argument is about.
 */
function fakeKv(initialGeneration?: string) {
	const store = new Map<string, string>();
	if (initialGeneration !== undefined) store.set(GENERATION_KEY, initialGeneration);

	return {
		store,
		get: vi.fn(async (key: string) => store.get(key) ?? null),
		put: vi.fn(async (key: string, value: string) => {
			store.set(key, value);
		}),
	};
}

const asKv = (kv: ReturnType<typeof fakeKv>) => kv as unknown as KVNamespace;

describe("invalidatePostCaches", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("moves the tenant's generation, which is what a late write cannot follow", async () => {
		const kv = fakeKv("1000");

		await invalidatePostCaches(asKv(kv), TENANT, SLUG);

		const moved = kv.store.get(GENERATION_KEY);
		expect(moved).toBeDefined();
		expect(moved).not.toBe("1000");
		// Forward only: a reader holding the old generation must never be served
		// by a generation that sorts before it.
		expect(Number(moved)).toBeGreaterThan(1000);
	});

	it("starts a tenant that has never been purged at generation 0", async () => {
		const kv = fakeKv();

		await invalidatePostCaches(asKv(kv), TENANT, SLUG);

		// The keys of the generation it moved past are the ones worth deleting,
		// and for a fresh tenant that is generation 0.
		expect(cache.del).toHaveBeenCalledWith(kv, postCacheKey(TENANT, "0", SLUG));
		expect(cache.del).toHaveBeenCalledWith(kv, postListCacheKey(TENANT, "0"));
	});

	it("deletes the keys of the generation it moved past, not the new one", async () => {
		const kv = fakeKv("1000");

		await invalidatePostCaches(asKv(kv), TENANT, SLUG);

		expect(cache.del).toHaveBeenCalledWith(kv, `garden:${TENANT}:g1000:${SLUG}`);
		expect(cache.del).toHaveBeenCalledWith(kv, `garden:list:${TENANT}:g1000`);
		expect(cache.del).toHaveBeenCalledTimes(2);
	});

	it("purges the listing even for a post that was never cached", async () => {
		// A create calls this before the post has ever been read. Deleting a key
		// that does not exist is a no-op; the listing still has to move.
		const kv = fakeKv("1000");

		await invalidatePostCaches(asKv(kv), TENANT, "brand-new");

		expect(kv.store.get(GENERATION_KEY)).not.toBe("1000");
		expect(cache.del).toHaveBeenCalledWith(kv, postListCacheKey(TENANT, "1000"));
	});

	it("is a no-op when kv is undefined", async () => {
		await invalidatePostCaches(undefined, TENANT, SLUG);

		expect(cache.del).not.toHaveBeenCalled();
	});

	it("moves the generation even when the previous one cannot be read", async () => {
		// A read failure must not turn a purge into a no-op: the bump does not
		// depend on knowing the old generation. What is lost is only the tidy-up,
		// and those keys fall out of reach on their own — no reader will look at
		// them again.
		const kv = fakeKv("1000");
		kv.get.mockRejectedValueOnce(new Error("KV unavailable"));

		await invalidatePostCaches(asKv(kv), TENANT, SLUG);

		expect(kv.store.get(GENERATION_KEY)).not.toBe("1000");
		expect(cache.del).not.toHaveBeenCalled();
	});

	it("swallows a failure to delete the stale keys", async () => {
		// The caller is usually a writer that has already committed. A cache that
		// cannot be cleaned is not a reason to fail the write.
		const kv = fakeKv("1000");
		vi.mocked(cache.del).mockRejectedValueOnce(new Error("KV timeout"));

		await expect(invalidatePostCaches(asKv(kv), TENANT, SLUG)).resolves.toBeUndefined();
	});

	it("still moves the generation when the delete throws", async () => {
		// The move is the part that makes a late write unreachable, so it has to
		// happen even when the tidying-up does not.
		const kv = fakeKv("1000");
		vi.mocked(cache.del).mockRejectedValue(new Error("KV timeout"));

		await invalidatePostCaches(asKv(kv), TENANT, SLUG);

		expect(kv.store.get(GENERATION_KEY)).not.toBe("1000");
	});
});

describe("readPostCacheGeneration", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("reports generation 0 for a tenant that has never been purged", async () => {
		await expect(readPostCacheGeneration(asKv(fakeKv()), TENANT)).resolves.toBe("0");
	});

	it("reports the stored generation", async () => {
		await expect(readPostCacheGeneration(asKv(fakeKv("1000")), TENANT)).resolves.toBe("1000");
	});

	it("reports null when the counter cannot be read, so the caller skips the cache", async () => {
		// A reader that cannot tell which generation is current has no safe key.
		// Serving a guess is how an unpublished post stays up; a cold read is not.
		const kv = fakeKv("1000");
		kv.get.mockRejectedValueOnce(new Error("KV unavailable"));

		await expect(readPostCacheGeneration(asKv(kv), TENANT)).resolves.toBeNull();
	});
});
