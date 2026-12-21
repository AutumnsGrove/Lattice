/**
 * Which model a tenant's stored timeline config should run as today.
 *
 * Kept out of the `./timeline` barrel so the nightly worker can import it
 * without pulling Svelte components into a Cloudflare Worker bundle.
 */

import {
	DEFAULT_OPENROUTER_MODEL,
	getModelCapabilities,
	resolveModelId,
} from "@autumnsgrove/lumen-registry";

/** What a tenant's stored model choice runs as today. */
export interface TimelineModelChoice {
	/** The model to ask for. Always one the registry knows. */
	model: string;
	/** Set when the stored choice could not be used as written. */
	warning: string | null;
}

/**
 * What a stored `openrouter_model` should run as today.
 *
 * Stored config outlives the model registry: a snapshot gets renamed or dropped,
 * and the row still names it. A retired ID follows its `retired.json` alias to the
 * successor; anything else the registry cannot vouch for falls back to the default
 * with a warning, because a missing day is worse than a different model — and the
 * run records which model actually answered.
 */
export function resolveTimelineModel(stored: string | null | undefined): TimelineModelChoice {
	const requested = stored?.trim() || DEFAULT_OPENROUTER_MODEL;
	const resolved = resolveModelId(requested);

	if (resolved !== requested) {
		return {
			model: resolved,
			warning: `model ${requested} was retired; using ${resolved}`,
		};
	}

	if (getModelCapabilities(resolved) === null) {
		return {
			model: DEFAULT_OPENROUTER_MODEL,
			warning: `model ${requested} is not in the registry; using ${DEFAULT_OPENROUTER_MODEL}`,
		};
	}

	return { model: resolved, warning: null };
}
