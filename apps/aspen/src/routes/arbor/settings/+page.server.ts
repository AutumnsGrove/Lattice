import { readAiKeySource } from "#lib/server/ai-key.js";
import type { PageServerLoad } from "./$types";
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: PageServerLoad = async ({ locals, platform }) => {
	const env = cloudflareEnv;

	// Most settings hub data comes from parent layouts:
	//   Root layout → data.siteSettings (grove_title, font_family, accent_color, etc.)
	//   Arbor layout → data.tenant (subdomain, displayName)
	//   Arbor layout → data.user (picture for OAuth avatar)
	//
	// Only blaze count and curio counts need separate queries.

	let customBlazeCount = 0;
	let curiosCount = 0;

	if (env?.DB && locals.tenantId) {
		// Per-query error handling — one failing doesn't break the other
		const [blazeResult, timelineCurio, galleryCurio] = await Promise.all([
			env.DB.prepare("SELECT COUNT(*) as count FROM blaze_definitions WHERE tenant_id = ?")
				.bind(locals.tenantId)
				.first<{ count: number }>()
				.catch((err) => {
					console.warn("[Settings Hub] blaze count query failed:", err);
					return null;
				}),
			// Curio config queries for Features card
			env.DB.prepare("SELECT enabled FROM timeline_curio_config WHERE tenant_id = ?")
				.bind(locals.tenantId)
				.first<{ enabled: number }>()
				.catch(() => null),
			env.DB.prepare("SELECT enabled FROM gallery_curio_config WHERE tenant_id = ?")
				.bind(locals.tenantId)
				.first<{ enabled: number }>()
				.catch(() => null),
		]);

		customBlazeCount = blazeResult?.count ?? 0;
		curiosCount = (timelineCurio?.enabled === 1 ? 1 : 0) + (galleryCurio?.enabled === 1 ? 1 : 0);
	}

	return {
		customBlazeCount,
		curiosCount,
		// Whether one AI key is set, for the card's status line (#1801).
		aiKeySource: await readAiKeySource(env, locals.tenantId),
	};
};
