import { loadCurioStatus } from "@autumnsgrove/curios/status";
import type { PageServerLoad } from "./$types";
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: PageServerLoad = async ({ locals, platform }) => {
	const env = cloudflareEnv;

	// The count comes from the list that defines "kept curios", not from a
	// number typed into the page. Both halves of this drifted: the copy said
	// "19 curios" and the count only looked at Timeline and Gallery, so a
	// tenant with a Guestbook or a Poll read as having none (#1619).
	const curios = await loadCurioStatus(env?.CURIO_DB, locals.tenantId);

	return {
		curiosCount: curios.filter((curio) => curio.enabled).length,
		curiosTotal: curios.length,
	};
};
