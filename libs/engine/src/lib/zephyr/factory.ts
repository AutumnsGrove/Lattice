/**
 * Zephyr Client Factory
 *
 * Creates ZephyrClient instances from SvelteKit cloudflareEnv context.
 * Use this in server routes where environment variables come from the platform.
 *
 * @example
 * ```typescript
 * import { createZephyrClient } from '@autumnsgrove/lattice/zephyr';
 *
 * export const POST: RequestHandler = async ({ platform }) => {
 *   const zephyr = createZephyrClient(cloudflareEnv);
 *   await zephyr.sendRaw({ ... });
 * };
 * ```
 */

import { ZephyrClient } from "./client";
import { env as cloudflareEnv } from "cloudflare:workers";

const DEFAULT_ZEPHYR_URL = "https://grove-zephyr.m7jv4v7npb.workers.dev";

/**
 * Raised when a Zephyr client is asked for without an API key.
 *
 * A missing key is not a runtime condition to work around: `ZephyrClient` hashes
 * it into `X-Zephyr-Binding`, so an empty key is `sha256("")` and every send is a
 * 401 the caller may never look at. `grove-export` shipped without the secret and
 * nobody found out until a Wanderer was promised an email that could not be sent
 * (#1883).
 */
export class ZephyrConfigError extends Error {
	constructor(worker?: string) {
		const where = worker ? ` on ${worker}` : "";
		super(
			`ZEPHYR_API_KEY is not set${where}. Zephyr answers 401 INVALID_API_KEY for ` +
				`every send made through a service binding. Fix it with: gw secret apply ` +
				`ZEPHYR_API_KEY -w <worker> --write`,
		);
		this.name = "ZephyrConfigError";
	}
}

/**
 * Create a ZephyrClient from platform environment variables.
 *
 * When a ZEPHYR Service Binding is available (deployed on Cloudflare),
 * requests route directly through internal networking instead of the public internet.
 *
 * @param env - Environment object with ZEPHYR_URL, ZEPHYR_API_KEY, and optional ZEPHYR binding
 * @returns Configured ZephyrClient instance
 * @throws {ZephyrConfigError} when a binding is present but the key is not
 */
export function createZephyrClient(env: {
	ZEPHYR_URL?: string;
	ZEPHYR_API_KEY?: string;
	ZEPHYR?: {
		fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
	};
}): ZephyrClient {
	// A binding means a Worker is meant to send internally — and there is no such
	// thing as an unauthenticated send. Failing here names the secret and the
	// remedy; letting it through produces a 401 from a hash of the empty string,
	// which reads like a provider outage rather than a missing deploy step.
	if (env.ZEPHYR && !env.ZEPHYR_API_KEY) {
		throw new ZephyrConfigError();
	}

	return new ZephyrClient({
		baseUrl: env.ZEPHYR_URL || DEFAULT_ZEPHYR_URL,
		apiKey: env.ZEPHYR_API_KEY || "",
		fetcher: env.ZEPHYR,
	});
}
