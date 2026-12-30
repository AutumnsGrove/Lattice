/**
 * Vista Workers — server load
 *
 * Loads worker metrics from the last 24 hours.
 */

import type { PageServerLoad } from "./$types";
import {
	getWorkerMetrics,
	getCollectionStatus,
} from "@autumnsgrove/lattice/monitoring/observability";
import type { CollectionStatus } from "@autumnsgrove/lattice/monitoring/observability";
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: PageServerLoad = async ({ parent, platform }) => {
	await parent();

	const db = cloudflareEnv.OBS_DB;

	if (!db) {
		return { metrics: [], collectionStatus: null as CollectionStatus | null, dbAvailable: false };
	}

	const [result, collectionStatus] = await Promise.all([
		getWorkerMetrics(db, 24).catch(() => []),
		getCollectionStatus(db),
	]);

	// Group metrics by service name — each service will have multiple metric types
	const byService = new Map<
		string,
		{
			serviceName: string;
			lastSeen: number;
			requests: number;
			errors: number;
			p50: number | null;
			p95: number | null;
		}
	>();

	for (const row of result) {
		if (!byService.has(row.serviceName)) {
			byService.set(row.serviceName, {
				serviceName: row.serviceName,
				lastSeen: row.recordedAt,
				requests: 0,
				errors: 0,
				p50: null,
				p95: null,
			});
		}
		const entry = byService.get(row.serviceName)!;
		if (row.recordedAt > entry.lastSeen) entry.lastSeen = row.recordedAt;

		if (row.metricType === "requests") entry.requests = row.value;
		else if (row.metricType === "errors") entry.errors = row.value;
		else if (row.metricType === "latency_p50") entry.p50 = row.value;
		else if (row.metricType === "latency_p95") entry.p95 = row.value;
	}

	const workers = Array.from(byService.values()).sort((a, b) =>
		a.serviceName.localeCompare(b.serviceName),
	);

	return { workers, collectionStatus, dbAvailable: true };
};
