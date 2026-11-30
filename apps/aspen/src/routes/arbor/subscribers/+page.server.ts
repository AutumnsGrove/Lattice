import { ARBOR_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import type { PageServerLoad } from "./$types";

/**
 * Who follows this grove by email.
 *
 * `subscriptions` is the one true list of grove followers (#1860). `email_signups`
 * is a different thing: marketing signups collected on landing, with no tenant at
 * all. This page used to read `email_signups` filtered on a `tenant_id` column
 * that never existed, so it 500ed for every author who opened it.
 *
 * There is no "unsubscribed" number to show. Unsubscribing deletes the row (and
 * its tokens), so the only honest figure is how many people are subscribed now.
 */

interface SubscriberRow {
	email: string;
	created_at: number;
	timezone: string;
	preferred_hour: number;
}

export const load: PageServerLoad = async ({ locals, platform }) => {
	if (!platform?.env?.DB) {
		throwGroveError(500, ARBOR_ERRORS.DB_NOT_AVAILABLE, "Arbor");
	}

	const tenantId = locals.tenantId;
	if (!tenantId) {
		throwGroveError(400, ARBOR_ERRORS.TENANT_CONTEXT_REQUIRED, "Arbor");
	}

	try {
		// SECURITY: scoped by target_tenant_id — an author sees their own readers.
		const { results } = await platform.env.DB.prepare(
			`SELECT email, created_at, timezone, preferred_hour
			 FROM subscriptions
			 WHERE target_tenant_id = ?
			 ORDER BY created_at DESC
			 LIMIT 1000`,
		)
			.bind(tenantId)
			.all<SubscriberRow>();

		const subscribers = (results ?? []).map((row) => ({
			email: row.email,
			subscribedAt: row.created_at,
			timezone: row.timezone,
			preferredHour: row.preferred_hour,
		}));

		return { subscribers, totalActive: subscribers.length };
	} catch (err) {
		throwGroveError(500, ARBOR_ERRORS.LOAD_FAILED, "Arbor", { cause: err });
	}
};
