/**
 * Proving a write belongs to the Wanderer making it.
 *
 * `+layout.server.ts` redirects a visitor who is not signed in and refuses one
 * who does not own the grove in context — but a **form action runs before the
 * load functions**, so that guard never covers a write. An action that only
 * reads `locals.tenantId` is therefore open to anyone who can reach the host:
 * `locals.tenantId` comes from the request's subdomain, not from the session.
 *
 * That is not a theoretical gap. Before this file existed, an anonymous POST to
 * `/arbor/curios/gallery?/save` wrote another grove's gallery config, and the
 * same shape was in three more curio panels and `/arbor/subscribers`.
 *
 * `short-links.ts` documents the same rule for its own routes; this is the
 * version that does not also hand back a short-link owner.
 */

import { getVerifiedTenantId, type SessionError } from "@autumnsgrove/lattice/auth/session";
import { ARBOR_ERRORS, throwGroveError, type GroveErrorDef } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

export type TenantAccess =
	| { ok: true; tenantId: string }
	| { ok: false; status: number; error: GroveErrorDef };

/**
 * The grove this request may write to, or why it may not.
 *
 * Call it at the top of every action that touches tenant-scoped data and
 * `fail(access.status, { error: access.error.userMessage, error_code: access.error.code })`
 * when it refuses.
 */
export async function requireTenantOwner(
	platform: App.Platform | undefined,
	locals: App.Locals,
): Promise<TenantAccess> {
	const db = cloudflareEnv.DB;
	if (!db) return { ok: false, status: 500, error: ARBOR_ERRORS.DB_NOT_AVAILABLE };

	const tenantId = locals.tenantId;
	if (!tenantId) return { ok: false, status: 400, error: ARBOR_ERRORS.TENANT_CONTEXT_REQUIRED };

	// Demo mode signs in a synthetic user against a demo grove on purpose; the
	// real ownership check would refuse every save in it. The bypass needs
	// `DEMO_MODE_SECRET`, which is not set in production.
	if (locals.isDemoMode) return { ok: true, tenantId };

	if (!locals.user) return { ok: false, status: 401, error: ARBOR_ERRORS.UNAUTHORIZED };

	try {
		await getVerifiedTenantId(db, tenantId, locals.user);
	} catch (err) {
		const status = (err as SessionError).status ?? 403;
		return {
			ok: false,
			status,
			error: status === 401 ? ARBOR_ERRORS.UNAUTHORIZED : ARBOR_ERRORS.NOT_TENANT_OWNER,
		};
	}

	return { ok: true, tenantId };
}

/**
 * The same check, for an API route.
 *
 * `throwGroveError` renders through the error page, which is what a `+server.ts`
 * wants; a form action wants `fail()` with data the page can read. One guard,
 * two exits.
 *
 * @returns the verified tenant id
 */
export async function assertTenantOwner(
	platform: App.Platform | undefined,
	locals: App.Locals,
	route: string,
): Promise<string> {
	const access = await requireTenantOwner(platform, locals);
	if (!access.ok) {
		throwGroveError(access.status, access.error, route, { userId: locals.user?.id });
	}
	return access.tenantId;
}
