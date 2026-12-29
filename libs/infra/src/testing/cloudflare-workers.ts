/**
 * Vitest stand-in for the `cloudflare:workers` runtime module.
 *
 * adapter-cloudflare 10 removed `event.platform.env`; server code imports
 * `env` from `cloudflare:workers` instead. Vitest has no workerd runtime, so
 * every vitest config aliases that specifier here. Tests seed `env` with
 * their fakes (see `resetCloudflareEnv`) before calling handlers.
 */
export const env: Record<string, any> = {};

export const ctx = {
	waitUntil(_promise: unknown) {},
	passThroughOnException() {},
};

export function waitUntil(_promise: unknown) {}

/** Replace the mock env with exactly the passed bindings. */
export function resetCloudflareEnv<T extends Record<string, any> = Record<string, any>>(
	next: T = {} as T,
): T {
	for (const key of Object.keys(env)) delete env[key];
	Object.assign(env, next);
	return next;
}
