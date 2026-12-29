import { fail } from "@sveltejs/kit";
import { ARBOR_ERRORS, throwGroveError } from "@autumnsgrove/lattice/errors";
import {
	getReplyToAddress,
	setReplyToAddress,
} from "@autumnsgrove/lattice/server/services/subscriptions";
import { requireTenantOwner } from "#lib/server/tenant-access.js";
import type { Actions, PageServerLoad } from "./$types";
import { env as cloudflareEnv } from "cloudflare:workers";

/** Deliberately loose: one @, something either side, a dot in the domain. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
	if (!cloudflareEnv.DB) {
		throwGroveError(500, ARBOR_ERRORS.DB_NOT_AVAILABLE, "Arbor");
	}

	const tenantId = locals.tenantId;
	if (!tenantId) {
		throwGroveError(400, ARBOR_ERRORS.TENANT_CONTEXT_REQUIRED, "Arbor");
	}

	try {
		// SECURITY: scoped by target_tenant_id — an author sees their own readers.
		const replyTo = await getReplyToAddress(cloudflareEnv.DB, tenantId);

		const { results } = await cloudflareEnv.DB.prepare(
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

		return { subscribers, totalActive: subscribers.length, replyTo };
	} catch (err) {
		throwGroveError(500, ARBOR_ERRORS.LOAD_FAILED, "Arbor", { cause: err });
	}
};

/**
 * Where replies to this grove's email updates go (#1865).
 *
 * Grove holds exactly one address per grove — the owner's login identity — and
 * publishing that to every subscriber is not something to do on someone's behalf.
 * So it is opt-in: an address the author chooses to publish, or none at all, in
 * which case replies reach Grove.
 */
export const actions: Actions = {
	saveReplyTo: async ({ request, locals, platform }) => {
		const access = await requireTenantOwner(platform, locals);
		if (!access.ok) {
			return fail(access.status, { replyToError: access.error.userMessage });
		}

		if (!cloudflareEnv.DB) return fail(503, { replyToError: "Database unavailable" });

		const tenantId = locals.tenantId;
		if (!tenantId) return fail(400, { replyToError: "No grove in context" });

		const form = await request.formData();
		const raw = form.get("replyTo")?.toString().trim() ?? "";

		if (raw && !EMAIL_SHAPE.test(raw)) {
			return fail(400, {
				replyToError: "That doesn't look like an email address.",
				replyTo: raw,
			});
		}

		await setReplyToAddress(cloudflareEnv.DB, tenantId, raw || null);

		return {
			replyToSaved: raw
				? `Replies to your email updates now go to ${raw}.`
				: "Replies now reach Grove.",
			replyTo: raw,
		};
	},
};
