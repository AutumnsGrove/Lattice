/**
 * Wayfinder Identity Configuration
 *
 * The Wayfinder is the platform owner (Autumn). This is the single source of
 * truth for who that is — every surface (engine, Heartwood, Aspen, Landing,
 * Domains) reads from here.
 *
 * The platform address is stable and lives in the repo. Personal mailboxes —
 * the ones Autumn actually reads — come from the `WAYFINDER_EMAILS`
 * environment variable (comma-separated, set through Warden or
 * `wrangler secret put`), so a fork or a new maintainer does not inherit her
 * inbox as a back door.
 *
 * Seed it once per request, from the surface's own bindings:
 *
 * ```ts
 * import { configureWayfinder } from "@autumnsgrove/lattice/platform/config/wayfinder";
 * configureWayfinder(event.platform?.env); // SvelteKit hook
 * configureWayfinder(c.env);               // Hono middleware
 * ```
 *
 * On Cloudflare, module state persists per isolate, so the value is seeded
 * again on every request rather than once at boot.
 */

/** The platform's own Wayfinder address. Always a Wayfinder. */
export const WAYFINDER_PLATFORM_EMAIL = "autumn@grove.place";

/** Anything a surface's bindings need to expose for this module. */
export interface WayfinderEnv {
	/** Comma-separated personal addresses, e.g. "autumnbrown23@pm.me" */
	WAYFINDER_EMAILS?: string;
}

let personalEmails: readonly string[] = [];

/** Seed the personal addresses from the surface's bindings. */
export function configureWayfinder(env: WayfinderEnv | undefined | null): void {
	const raw = env?.WAYFINDER_EMAILS;
	if (!raw) {
		personalEmails = [];
		return;
	}
	personalEmails = raw
		.split(",")
		.map((email) => email.trim().toLowerCase())
		.filter(Boolean);
}

/** Every Wayfinder address: the platform's own, then the personal ones. */
export function wayfinderEmails(): readonly string[] {
	return [WAYFINDER_PLATFORM_EMAIL, ...personalEmails];
}

/**
 * Check if an email belongs to the Wayfinder.
 * Handles null/undefined and case normalization internally.
 */
export function isWayfinder(email: string | undefined | null): boolean {
	if (!email) return false;
	const normalized = email.toLowerCase();
	return wayfinderEmails().includes(normalized);
}
