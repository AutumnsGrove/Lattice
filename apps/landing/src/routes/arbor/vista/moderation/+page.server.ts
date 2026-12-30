/**
 * Vista Moderation — server load
 */

import type { PageServerLoad } from "./$types";
import { aggregatePetal, aggregateThorn } from "@autumnsgrove/lattice/monitoring/observability";
import type {
	PetalAggregateResult,
	ThornAggregateResult,
} from "@autumnsgrove/lattice/monitoring/observability";
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: PageServerLoad = async ({ parent, platform }) => {
	await parent();

	const db = cloudflareEnv.DB;

	if (!db) {
		return {
			petal: null as PetalAggregateResult | null,
			thorn: null as ThornAggregateResult | null,
			dbAvailable: false,
		};
	}

	const [petalResult, thornResult] = await Promise.allSettled([
		aggregatePetal(db),
		aggregateThorn(db),
	]);

	const petal = petalResult.status === "fulfilled" ? (petalResult.value.data ?? null) : null;
	const thorn = thornResult.status === "fulfilled" ? (thornResult.value.data ?? null) : null;

	return { petal, thorn, dbAvailable: true };
};
