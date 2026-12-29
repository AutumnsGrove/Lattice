/**
 * GET /api/admin/observability/durable-objects — Durable Object class metrics
 *
 * Returns the latest stats per DO class from observability_do_stats.
 * Classes with no data are returned with awaitingInstrumentation: true
 * using the SERVICE_REGISTRY as the source of known DO class names.
 * Wayfinder access required.
 */

import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { SERVICE_REGISTRY } from "@autumnsgrove/lattice/monitoring/observability";
import { isWayfinder } from "@autumnsgrove/lattice/platform/config";
import { env as cloudflareEnv } from "cloudflare:workers";

interface DOStatsRow {
	class_name: string;
	active_count: number;
	hibernating_count: number;
	alarm_count: number;
	storage_bytes: number;
	instrumentation_status: string;
	recorded_at: number;
}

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
		// Get the latest row per DO class
		const result = await db
			.prepare(
				`SELECT s1.class_name, s1.active_count, s1.hibernating_count,
                s1.alarm_count, s1.storage_bytes, s1.instrumentation_status, s1.recorded_at
         FROM observability_do_stats s1
         WHERE s1.recorded_at = (
           SELECT MAX(s2.recorded_at) FROM observability_do_stats s2
           WHERE s2.class_name = s1.class_name
         )
         ORDER BY s1.class_name`,
			)
			.all<DOStatsRow>()
			.catch(() => ({ results: [] as DOStatsRow[] }));

		const rowsByClass = new Map((result.results ?? []).map((r) => [r.class_name, r]));

		// Merge with registry so all known DO classes appear, even uninstrumented ones
		const durableObjects = SERVICE_REGISTRY.durableObjects.map((entry) => {
			const row = rowsByClass.get(entry.className);
			if (row) {
				return {
					className: entry.className,
					workerScriptName: entry.workerScriptName,
					description: entry.description,
					activeInstances: row.active_count,
					hibernatingInstances: row.hibernating_count,
					totalAlarms: row.alarm_count,
					storageBytes: row.storage_bytes,
					recordedAt: row.recorded_at,
					awaitingInstrumentation: row.instrumentation_status !== "reporting",
				};
			}
			return {
				className: entry.className,
				workerScriptName: entry.workerScriptName,
				description: entry.description,
				activeInstances: 0,
				hibernatingInstances: 0,
				totalAlarms: 0,
				storageBytes: 0,
				recordedAt: null,
				awaitingInstrumentation: true,
			};
		});

		return json({ durableObjects });
	} catch (err) {
		console.error("[Vista/DurableObjects] Error:", err);
		return json(
			{ error: "GROVE-OBS-500", error_description: "An internal error occurred." },
			{ status: 500 },
		);
	}
};
