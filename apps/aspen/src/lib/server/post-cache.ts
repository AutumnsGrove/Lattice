/**
 * The post caches, in one place.
 *
 * Two keys carry a post to a reader: the post itself and the listing it appears
 * in. Everything that changes a post has to drop both, and "both" is a fact worth
 * writing down once — the key format is a cache contract, not a local detail.
 *
 * This lives outside `bloom-service` because Fireside changes a post's disclosure
 * and needs the same purge. Importing it from there made `publish` → `bloom-service`
 * → `publish` a cycle, and a cycle in a Worker bundle is not an error: the binding
 * is simply `undefined` at call time, and the route answers 500 with nothing in the
 * log to say why.
 *
 * ## Why the keys carry a generation
 *
 * Deleting a key does not stop a write that is already in flight. A reader can
 * miss, compute the *published* post, and land its `set` after a writer has
 * unpublished the post and deleted the key — and then the post answers 200 at its
 * public slug for the rest of the TTL. Awaiting the write does not close that
 * window either; it only moves it inside the request, because the reader's
 * `compute` still ran before the purge.
 *
 * So every key carries a generation stamp, and a purge *moves the generation*
 * rather than only deleting keys. A late write still lands — but it lands under
 * the generation nobody reads any more. The race stops being unlikely and starts
 * being unable to matter.
 *
 * The purge is not instant across Cloudflare's network: KV reads may lag a
 * generation bump by up to a minute in another colo. That is a bound on how
 * quickly an unpublish becomes visible, and it is far shorter than the TTLs it
 * replaces. It is not the race this file exists to remove.
 */

import * as cache from "@autumnsgrove/lattice/server/services/cache";

/**
 * Where a tenant's current cache generation lives.
 *
 * Written with raw KV rather than the cache service, so it carries no `grove:`
 * prefix and no TTL. It is a pointer, not a cached value: expiring it would
 * silently reset a tenant to generation 0, and the cache service's default TTL
 * is the one thing this key must not have.
 */
const GENERATION_KEY = (tenantId: string) => `garden:gen:${tenantId}`;

/** The generation a tenant starts at, before any purge has happened. */
const FIRST_GENERATION = "0";

/** The cached post itself. */
export const postCacheKey = (tenantId: string, generation: string, slug: string) =>
	`garden:${tenantId}:g${generation}:${slug}`;

/** The cached listing the post appears in. */
export const postListCacheKey = (tenantId: string, generation: string) =>
	`garden:list:${tenantId}:g${generation}`;

/**
 * The generation a reader should look under, or `null` if it cannot be known.
 *
 * `null` means "do not use the cache": a reader that cannot tell which
 * generation is current has no safe key to read, and serving a guess is how an
 * unpublished post stays up. Callers fall through to D1 instead.
 */
export async function readPostCacheGeneration(
	kv: KVNamespace,
	tenantId: string,
): Promise<string | null> {
	try {
		return (await kv.get(GENERATION_KEY(tenantId))) ?? FIRST_GENERATION;
	} catch (err) {
		console.error("[Cache] Failed to read post cache generation:", err);
		return null;
	}
}

/**
 * Move a tenant to a fresh generation, returning the one that was current.
 *
 * The stamp is a timestamp rather than an increment: two purges racing would
 * both read the same counter and write the same successor, so the second would
 * not invalidate anything the first had not. A timestamp has no such
 * lost-update problem — both writers land a stamp newer than any reader holds.
 */
async function bumpGeneration(kv: KVNamespace, tenantId: string): Promise<string | null> {
	const previous = await readPostCacheGeneration(kv, tenantId);

	try {
		await kv.put(GENERATION_KEY(tenantId), String(Date.now()));
	} catch (err) {
		// A purge that cannot move the generation still has to try the deletes
		// below: the caller is usually a writer that has already committed.
		console.error("[Cache] Failed to bump post cache generation:", err);
	}

	return previous;
}

/**
 * Drop every cached copy of a post and the listing it appears in.
 *
 * `slug` may name a post that has never been cached (a create) — deleting a key
 * that does not exist is a no-op, and the listing still has to be purged.
 */
export async function invalidatePostCaches(
	kv: KVNamespace | undefined,
	tenantId: string,
	slug: string,
): Promise<void> {
	if (!kv) return;

	// The bump has already happened inside `bumpGeneration` — it does not depend
	// on reading the previous generation. A null here means only that we cannot
	// name the keys worth deleting, so the tidy-up is skipped and the bump
	// stands on its own.
	const previous = await bumpGeneration(kv, tenantId);
	if (previous === null) return;

	// Best-effort hygiene, not correctness: the bump above is what makes these
	// unreachable. Deleting them keeps KV from holding an unpublished post for
	// a full TTL after the generation has moved past it.
	try {
		await Promise.all([
			cache.del(kv, postCacheKey(tenantId, previous, slug)),
			cache.del(kv, postListCacheKey(tenantId, previous)),
		]);
	} catch (err) {
		console.error("[Cache] Failed to invalidate post caches:", err);
	}
}
