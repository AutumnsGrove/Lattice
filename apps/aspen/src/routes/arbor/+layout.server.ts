import { redirect, isRedirect } from "@sveltejs/kit";
import {
	getEnabledFlags,
	isInGreenhouse,
	type FlagsRecord,
} from "@autumnsgrove/lattice/platform/feature-flags";
import { emailsMatch, normalizeEmail } from "@autumnsgrove/lattice/utils/user";
import { loadChannelMessages } from "@autumnsgrove/lattice/server/services/messages";
import { getTenantDb } from "@autumnsgrove/lattice/server/services/database";
import { getPendingCount } from "@autumnsgrove/lattice/server/services/reeds";
import { buildUploadAccessRequestUrl } from "@autumnsgrove/lattice/platform/config/porch";
import type { LayoutServerLoad } from "./$types";
import { env as cloudflareEnv } from "cloudflare:workers";

// Demo mode secret key for local development and screenshots
// Production MUST set DEMO_MODE_SECRET env var; demo mode is off without it

interface DemoUser {
	id: string;
	email: string;
	name: string;
	picture: string;
	isAdmin: boolean;
}

interface DemoTenant {
	id: string;
	subdomain: string;
	displayName: string;
}

// Must match DEMO_MODE_COOKIE_NAME in hooks.server.ts — that hook sets this
// cookie on the first `?demo=` request so navigating around Arbor afterward
// stays in demo mode without the secret needing to be on every URL.
const DEMO_MODE_COOKIE_NAME = "grove_demo_mode";

// Check if request is in demo mode (off by default unless DEMO_MODE_SECRET is set)
function isDemoRequest(
	url: URL,
	envSecret: string | undefined,
	cookieValue: string | undefined,
): boolean {
	if (!envSecret) return false;
	if (url.searchParams.get("demo") === envSecret) return true;
	return cookieValue === envSecret;
}

// Get demo user for screenshots and exploration
function getDemoUser(): DemoUser {
	return {
		id: "demo-user-001",
		email: "demo@grove.place",
		name: "Demo Explorer",
		picture: "https://cdn.grove.place/assets/default-avatar.png",
		isAdmin: true,
	};
}

// Get demo tenant for screenshots
function getDemoTenant(): DemoTenant {
	return {
		id: "demo-tenant-001",
		subdomain: "demo",
		displayName: "Demo Grove",
	};
}

// Disable prerendering for all admin routes
// Admin pages require authentication and should be server-rendered at request time
export const prerender = false;

interface TenantInfo {
	id: string;
	subdomain: string;
	displayName: string;
}

interface TenantRow {
	id: string;
	subdomain: string;
	display_name: string;
	email: string;
}

export const load: LayoutServerLoad = async ({ locals, url, platform, parent, cookies }) => {
	// Get parent layout data (includes navPages, siteSettings, context)
	const parentData = await parent();

	// Check for demo mode (for screenshots and development)
	const isDemoMode = isDemoRequest(
		url,
		cloudflareEnv.DEMO_MODE_SECRET,
		cookies.get(DEMO_MODE_COOKIE_NAME),
	);

	// SECURITY: Example tenant bypass removed for launch (tracked in #1120)
	// const isExampleTenant = locals.tenantId === "example-tenant-001";

	// Demo mode bypasses authentication (requires DEMO_MODE_SECRET env var)
	if (!locals.user && !isDemoMode) {
		throw redirect(302, `/auth/login?redirect=${encodeURIComponent(url.pathname)}`);
	}

	// Set up demo user/tenant if in demo mode
	let demoUser: DemoUser | null = null;
	let demoTenant: DemoTenant | null = null;

	if (isDemoMode) {
		demoUser = getDemoUser();
		demoTenant = getDemoTenant();
		// Set demo user on locals so downstream code can access it
		locals.user = demoUser;
	}

	// PERFORMANCE: Run independent queries in parallel to reduce navigation latency.
	// Previously sequential awaits stacked D1 latency (100-300ms each = 1-3s total).
	// Now: tenant, greenhouse+flags, and messages all run concurrently.
	// Only getPendingCount depends on flags result, so it runs after.

	const db = cloudflareEnv.DB;
	const kv = cloudflareEnv.CACHE_KV;
	const tenantId = locals.tenantId;

	// Phase 1: Run all independent queries in parallel
	const [tenantResult, flagsResult, messagesResult] = await Promise.all([
		// Tenant data + ownership verification
		tenantId && db
			? db
					.prepare(`SELECT id, subdomain, display_name, email FROM tenants WHERE id = ?`)
					.bind(tenantId)
					.first<TenantRow>()
					.catch((err) => {
						console.error("[Admin Layout] Failed to load tenant:", err);
						return null;
					})
			: Promise.resolve(null),

		// Flags: greenhouse check + flag evaluation (has internal dependency)
		tenantId && db && kv
			? (async () => {
					try {
						const flagsEnv = { DB: db, FLAGS_KV: kv };
						const inGreenhouse = await isInGreenhouse(tenantId, flagsEnv);
						const flags = await getEnabledFlags({ tenantId, inGreenhouse }, flagsEnv);
						return { flags, inGreenhouse };
					} catch (error) {
						console.error("[Admin Layout] Failed to load flags:", error);
						return { flags: {} as FlagsRecord, inGreenhouse: false };
					}
				})()
			: Promise.resolve({ flags: {} as FlagsRecord, inGreenhouse: false }),

		// Channel messages
		db ? loadChannelMessages(db, "arbor").catch(() => []) : Promise.resolve([]),
	]);

	// Process tenant result with ownership verification
	let tenant: TenantInfo | null = null;
	if (tenantResult) {
		const tenantEmail = tenantResult.email;
		const userEmail = locals.user?.email;
		const match = emailsMatch(tenantEmail, userEmail);

		if (!match && !isDemoMode) {
			console.warn("[Admin Auth] Ownership mismatch", {
				tenantId,
				tenantEmail: normalizeEmail(tenantEmail),
				userEmail: normalizeEmail(userEmail),
			});
			throw redirect(302, "/");
		}

		tenant = {
			id: tenantResult.id,
			subdomain: tenantResult.subdomain,
			displayName: tenantResult.display_name,
		};
	}

	// Use demo tenant if in demo mode (no database required)
	if (isDemoMode && !tenant) {
		tenant = demoTenant;
	}

	const { flags, inGreenhouse } = flagsResult;
	const messages = messagesResult;

	// Phase 2: Pending comment count (always loaded — Reeds is available to all grove owners)
	let pendingCommentCount = 0;
	if (db && tenantId) {
		try {
			const tenantDb = getTenantDb(db, { tenantId });
			pendingCommentCount = await getPendingCount(tenantDb);
		} catch {
			// Non-critical — continue without count
		}
	}

	return {
		...parentData,
		user: locals.user,
		tenant,
		flags,
		inGreenhouse,
		isDemoMode,
		csrfToken: locals.csrfToken,
		messages,
		pendingCommentCount,
		// One link, built once, for every editor under Arbor (#1626). The editor
		// renders the door when the upload gate says no; only this layout knows
		// which grove is being written in and who to address.
		uploadAccessUrl: tenant
			? buildUploadAccessRequestUrl({
					subdomain: tenant.subdomain,
					name: locals.user?.name,
					email: locals.user?.email,
				})
			: null,
	};
};
