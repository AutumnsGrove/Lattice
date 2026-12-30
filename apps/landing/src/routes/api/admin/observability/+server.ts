/**
 * GET /api/admin/observability — Overview summary for Vista dashboard
 *
 * Returns last collection timestamp, active alert count, health summary
 * per endpoint, and whether the collector has run (data-driven check).
 * Wayfinder access required.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { getObservabilityOverview } from "@autumnsgrove/lattice/monitoring/observability";
import { isWayfinder } from "@autumnsgrove/lattice/platform/config";
import { env as cloudflareEnv } from "cloudflare:workers";

export const GET: RequestHandler = async ({ platform, locals }) => {
	const db = cloudflareEnv.OBS_DB;
	if (!db)
		return json(
			{ error: "GROVE-OBS-503", error_description: "Database unavailable" },
			{ status: 503 },
		);
	if (!isWayfinder(locals.user?.email ?? ""))
		return json(
			{ error: "GROVE-OBS-403", error_description: "Wayfinder access required" },
			{ status: 403 },
		);

	try {
		const overview = await getObservabilityOverview(db);
		return json(overview);
	} catch (err) {
		console.error("[Vista/Overview] Error:", err);
		return json(
			{ error: "GROVE-OBS-500", error_description: "An internal error occurred." },
			{ status: 500 },
		);
	}
};
