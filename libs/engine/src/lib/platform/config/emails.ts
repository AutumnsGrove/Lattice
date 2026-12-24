/**
 * Operational Email Configuration
 *
 * All @grove.place email addresses used as senders or recipients.
 *
 * Two shapes, deliberately:
 *
 * - `from` is the pre-formatted `Name <address>` header, for call sites that
 *   talk to Resend directly.
 * - `sendAs(key)` returns `{ from: address, fromName: name }` for Zephyr,
 *   which assembles the header itself. Handing Zephyr a pre-formatted `from`
 *   produces `Grove <Grove <hello@grove.place>>`.
 *
 * Every sender belongs here. A call site that names no sender sends as a
 * person, which is right for a letter and wrong for anything Grove says on
 * its own behalf.
 */

/** Build a sender entry: one address, one name, one header. */
function sender(address: string, name: string) {
	return { address, name, from: `${name} <${address}>` };
}

export const GROVE_EMAILS = {
	/** Autumn's personal Grove email — feedback recipient, letters sender */
	autumn: sender("autumn@grove.place", "Autumn"),

	/** General support — billing, account issues, public contact */
	support: sender("hello@grove.place", "Grove"),

	/** Authentication emails (verification, password reset) */
	auth: sender("auth@grove.place", "GroveAuth"),

	/** Feedback notifications, including Trace */
	feedback: sender("feedback@grove.place", "Grove"),

	/**
	 * Platform notifications about someone else's work — subscription digests.
	 * The display name is the grove's, built per send.
	 */
	notifications: sender("notifications@grove.place", "Grove"),

	/**
	 * Porch (support conversations)
	 *
	 * `from` is the system voice, for notifications to Autumn.
	 * `fromAutumn` is her replying from the same address.
	 */
	porch: {
		...sender("porch@grove.place", "The Porch at Grove"),
		fromAutumn: "Autumn at Grove <porch@grove.place>",
	},

	/** Status page notifications */
	status: sender("status@grove.place", "Grove Status"),

	/** Security vulnerability reports */
	security: sender("security@grove.place", "Grove Security"),

	/** Infrastructure alerts (clearing-monitor) */
	alerts: sender("alerts@grove.place", "Grove Alerts"),
} as const;

export type GroveEmailConfig = typeof GROVE_EMAILS;

/** Any sender in the table — `sendAs("support")`, `sendAs("autumn")`. */
export type GroveSender = keyof GroveEmailConfig;

/**
 * Resolve a sender for Zephyr.
 *
 * Zephyr builds the `Name <address>` header itself from `from` + `fromName`,
 * so this returns the bare address, never the pre-formatted string.
 */
export function sendAs(service: GroveSender): { from: string; fromName: string } {
	const entry: { address: string; name: string } = GROVE_EMAILS[service];
	return { from: entry.address, fromName: entry.name };
}
