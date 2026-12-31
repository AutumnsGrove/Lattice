/**
 * Secrets the Worker can run without.
 *
 * `cf deploy` treats every `bindings.secret()` in a cloudflare.config.ts as
 * required, and refuses to deploy a Worker that doesn't have it. Local dev
 * only loads the `.dev.vars` keys the config declares. So optional secrets are
 * declared locally and left out of a deploy build (`GROVE_DEPLOY=1`).
 *
 * A secret already set on a Worker stays on it either way.
 */
export function localOnly<T extends object>(secrets: T): Partial<T> {
	return process.env.GROVE_DEPLOY ? {} : secrets;
}
