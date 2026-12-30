/**
 * Loom — SvelteKit Adapter
 *
 * Helpers for accessing Durable Objects from SvelteKit
 * server-side code (load functions, form actions, API routes).
 *
 * @example
 * ```typescript
 * import { getLoomDO } from '@autumnsgrove/loom/sveltekit';
 *
 * // In a +page.server.ts load function:
 * const contentDO = getLoomDO("POST_CONTENT", `content:${tenantId}:${slug}`);
 * const response = await contentDO.fetch(new Request("https://do/content"));
 * ```
 */

import { env as cloudflareEnv } from "cloudflare:workers";
import { getLoomStub, loomFetch, loomFetchJson } from "../factory.js";
import { LOOM_ERRORS, logLoomError } from "../errors.js";

/**
 * Get a DO stub from the Worker's `cloudflare:workers` env.
 *
 * adapter-cloudflare 10 no longer populates `event.platform`, so the bindings
 * come from the runtime env module instead of a platform argument.
 *
 * @param bindingName - The DO binding name in cloudflare.config.ts (e.g. "POST_CONTENT")
 * @param name - The DO instance name (used with idFromName)
 */
export function getLoomDO<T extends Rpc.DurableObjectBranded>(
	bindingName: string,
	name: string,
): DurableObjectStub<T> {
	const namespace = (cloudflareEnv as unknown as Record<string, unknown>)[bindingName] as
		| DurableObjectNamespace<T>
		| undefined;

	if (!namespace) {
		logLoomError(LOOM_ERRORS.INIT_FAILED, { bindingName, name });
		throw new Error(
			`[Loom] DO binding "${bindingName}" not found in env. Check cloudflare.config.ts.`,
		);
	}

	return getLoomStub(namespace, name);
}

/**
 * Fetch JSON from a DO via the Worker env.
 * Combines getLoomDO + loomFetchJson in one call.
 */
export async function fetchLoomJson<T>(
	bindingName: string,
	name: string,
	path: string,
	method = "GET",
	body?: unknown,
): Promise<T> {
	const stub = getLoomDO(bindingName, name);
	return loomFetchJson<T>(stub, path, method, body);
}

// Re-export factory helpers for convenience
export { loomFetch, loomFetchJson } from "../factory.js";
