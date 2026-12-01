/**
 * Curio Error Catalog
 *
 * Structured error codes for the four live curios and their admin panels.
 * Covers the shared failures (no database, a form that did not validate) and
 * the per-curio failures a Wanderer can actually see.
 *
 * Format: CURIO-NNN
 * Ranges:
 *   010-019  Shared — reached from more than one curio panel
 *   020-029  Gallery
 *   030-039  Guestbook
 *   040-049  Polls
 *   050-059  Timeline
 *
 * `CURIO-TL-001` predates this table and keeps its code: it is referenced by
 * the timeline secrets loader, and renumbering an error people may have in a
 * support thread buys nothing.
 *
 * Every code here is one a person can hit through the UI. A failure that only
 * a log reader can see belongs in `console.error` or `logGroveError`, not in a
 * numbered range — a code nobody can look up is a code that helps nobody.
 */

import type { GroveErrorDef } from "@autumnsgrove/grove-errors";

export const CURIO_ERRORS = {
	// ─────────────────────────────────────────────────────────────────────────
	// Shared (010-019)
	// ─────────────────────────────────────────────────────────────────────────

	CURIO_DB_UNAVAILABLE: {
		code: "CURIO-010",
		category: "bug",
		userMessage: "We can't reach your curio settings right now. Please try again in a moment.",
		adminMessage:
			"CURIO_DB binding missing (platform.env.CURIO_DB) in a curio admin route. " +
			"Note this is not platform.env.DB — the curio tables live in grove-curios-db.",
	},

	INVALID_FORM: {
		code: "CURIO-011",
		category: "user",
		userMessage: "Some of what you entered doesn't look right. Check the fields and try again.",
		adminMessage: "Form payload failed zod validation in a curio panel action.",
	},

	SAVE_FAILED: {
		code: "CURIO-012",
		category: "bug",
		userMessage: "We couldn't save that. Please try again — nothing was lost.",
		adminMessage: "D1 write failed while upserting a curio config row.",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Gallery (020-029)
	// ─────────────────────────────────────────────────────────────────────────

	GALLERY_CONFIG_INVALID: {
		code: "CURIO-020",
		category: "user",
		userMessage:
			"Some of those gallery settings aren't allowed. Check the page size and grid style.",
		adminMessage:
			"Gallery config values fell outside the allowed sets (gridStyle, thumbnailSize, itemsPerPage).",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Guestbook (030-039)
	// ─────────────────────────────────────────────────────────────────────────

	GUESTBOOK_SAVE_FAILED: {
		code: "CURIO-030",
		category: "bug",
		userMessage: "We couldn't save your guestbook settings. Please try again.",
		adminMessage:
			"Guestbook config upsert failed; check guestbook_config schema and the style/backing allowlists.",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Polls (040-049)
	// ─────────────────────────────────────────────────────────────────────────

	POLL_NOT_FOUND: {
		code: "CURIO-040",
		category: "user",
		userMessage: "That poll is gone — it may have been deleted in another tab.",
		adminMessage: "Poll action referenced an id with no row for this tenant.",
	},

	POLL_QUESTION_REQUIRED: {
		code: "CURIO-041",
		category: "user",
		userMessage: "A poll needs a question before it can go anywhere.",
		adminMessage: "Poll create submitted with an empty question after trimming.",
	},

	POLL_TOO_FEW_OPTIONS: {
		code: "CURIO-042",
		category: "user",
		userMessage: "A poll needs at least two answers to choose between.",
		adminMessage: "Poll create submitted with fewer than two non-empty options.",
	},

	// ─────────────────────────────────────────────────────────────────────────
	// Timeline (050-059)
	// ─────────────────────────────────────────────────────────────────────────

	TIMELINE_SAVE_FAILED: {
		code: "CURIO-050",
		category: "bug",
		userMessage: "We couldn't save your timeline settings. Please try again.",
		adminMessage: "timeline_curio_config upsert failed.",
	},

	TIMELINE_GITHUB_USERNAME_REQUIRED: {
		code: "CURIO-051",
		category: "user",
		userMessage: "A timeline needs a GitHub username to know whose days to read.",
		adminMessage:
			"timeline enabled with an empty github username; the fetch has nothing to ask GitHub for.",
	},

	SECRETS_MANAGER_FAILED: {
		code: "CURIO-TL-001",
		category: "admin",
		userMessage: "Unable to load your API keys. Please try again.",
		adminMessage: "SecretsManager.get failed — check GROVE_KEK and the tenant DEK",
	},
} as const satisfies Record<string, GroveErrorDef>;
