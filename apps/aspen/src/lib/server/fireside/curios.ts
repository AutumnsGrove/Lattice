/**
 * The writer's curios, for `read_curio`.
 *
 * A curio is a small living part of a Grove site — a gallery, a guestbook, a
 * poll, a timeline. Each keeps its own tables, and the registry below is the
 * only list: adding a curio means adding an entry here, and both the index and
 * the named read follow from it.
 *
 * Where the rows live is not one answer. Gallery rows were consolidated into the
 * engine DB by migration 110 — that is where uploads write — while guestbook,
 * polls and timeline live in `CURIO_DB`. Each entry names the database it reads,
 * and a missing binding reads as nothing there.
 *
 * Anything a visitor wrote is untrusted text: guestbook entries are wrapped with
 * `secureUserContent` before the model sees them, the same way the writer's own
 * transcript lines are.
 */

import { secureUserContent } from "@autumnsgrove/lattice/ai/lumen";

export interface CurioEntry {
	id: string;
	name: string;
	/** How much is here, in a few words: "12 images, 3 collections". */
	summary: string;
}

/** What `read_curio` reads through, so tests can hand it curios without a database. */
export interface CurioLibrary {
	/** Every curio this writer has something in, with a one-line summary. */
	index(): Promise<CurioEntry[]>;
	/** Bounded content for one curio, or null when it is empty or unreadable. */
	read(id: string, limit?: number): Promise<string | null>;
}

export interface CurioDatabases {
	/** The engine DB — gallery tables live here since migration 110. */
	engine?: D1Database;
	/** The curios DB — guestbook, polls and timeline. */
	curios?: D1Database;
}

/** Every curio the registry knows, whether or not the writer uses it. */
export const CURIOS: readonly { id: string; name: string }[] = [
	{ id: "gallery", name: "Gallery" },
	{ id: "guestbook", name: "Guestbook" },
	{ id: "polls", name: "Polls" },
	{ id: "timeline", name: "Timeline" },
];

/** How many rows a named read returns at most. */
export const CURIO_READ_LIMIT = 20;
export const DEFAULT_CURIO_LIMIT = 10;
/** How much of one entry's text the model reads. */
export const CURIO_ENTRY_CHARS = 400;

export const NO_CURIOS: CurioLibrary = {
	async index() {
		return [];
	},
	async read() {
		return null;
	},
};

export function curioName(id: string): string | undefined {
	return CURIOS.find((curio) => curio.id === id)?.name;
}

interface CurioDefinition {
	id: string;
	/** The one-line index summary, or null when the writer has nothing here. */
	summary(dbs: CurioDatabases, tenantId: string): Promise<string | null>;
	/** Bounded, model-facing text, or null when there is nothing to read. */
	read(dbs: CurioDatabases, tenantId: string, limit: number): Promise<string | null>;
}

function plural(n: number, one: string, many: string): string {
	return `${n} ${n === 1 ? one : many}`;
}

async function count(
	db: D1Database | undefined,
	sql: string,
	...bindings: unknown[]
): Promise<number> {
	if (!db) return 0;
	try {
		const row = await db
			.prepare(sql)
			.bind(...bindings)
			.first<{ n: number }>();
		return row?.n ?? 0;
	} catch (cause) {
		console.error("Fireside read_curio: count failed", cause);
		return 0;
	}
}

function cutoff(text: string, max: number): string {
	const trimmed = text.trim();
	return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

// ── Gallery (engine DB) ─────────────────────────────────────────────────────

interface GalleryRow {
	title: string;
	description: string | null;
	taken: string | null;
}

const gallery: CurioDefinition = {
	id: "gallery",
	async summary({ engine }, tenantId) {
		const images = await count(
			engine,
			"SELECT COUNT(*) AS n FROM gallery_images WHERE tenant_id = ?",
			tenantId,
		);
		if (images === 0) return null;
		const collections = await count(
			engine,
			"SELECT COUNT(*) AS n FROM gallery_collections WHERE tenant_id = ?",
			tenantId,
		);
		return collections === 0
			? plural(images, "image", "images")
			: `${plural(images, "image", "images")}, ${plural(collections, "collection", "collections")}`;
	},
	async read({ engine }, tenantId, limit) {
		if (!engine) return null;
		try {
			const { results } = await engine
				.prepare(
					`SELECT COALESCE(NULLIF(custom_title, ''), NULLIF(parsed_slug, ''), r2_key) AS title,
					        COALESCE(NULLIF(custom_description, ''), NULLIF(alt_text, '')) AS description,
					        COALESCE(NULLIF(custom_date, ''), NULLIF(parsed_date, ''), NULLIF(uploaded_at, '')) AS taken
					   FROM gallery_images
					  WHERE tenant_id = ?
					  ORDER BY COALESCE(NULLIF(custom_date, ''), NULLIF(parsed_date, ''), uploaded_at) DESC
					  LIMIT ?`,
				)
				.bind(tenantId, limit)
				.all<GalleryRow>();

			const rows = results ?? [];
			if (rows.length === 0) return null;

			return rows
				.map((row) => {
					const when = row.taken ? ` (${row.taken.slice(0, 10)})` : "";
					const what = row.description ? ` — ${cutoff(row.description, CURIO_ENTRY_CHARS)}` : "";
					return `- "${row.title}"${when}${what}`;
				})
				.join("\n");
		} catch (cause) {
			console.error("Fireside read_curio: gallery read failed", cause);
			return null;
		}
	},
};

// ── Guestbook (curios DB) ───────────────────────────────────────────────────

interface GuestbookRow {
	name: string;
	message: string;
	approved: number;
	created_at: string;
}

const guestbook: CurioDefinition = {
	id: "guestbook",
	async summary({ curios }, tenantId) {
		const entries = await count(
			curios,
			"SELECT COUNT(*) AS n FROM guestbook_entries WHERE tenant_id = ?",
			tenantId,
		);
		if (entries === 0) return null;
		const pending = await count(
			curios,
			"SELECT COUNT(*) AS n FROM guestbook_entries WHERE tenant_id = ? AND approved = 0",
			tenantId,
		);
		return pending === 0
			? plural(entries, "entry", "entries")
			: `${plural(entries, "entry", "entries")}, ${pending} awaiting approval`;
	},
	async read({ curios }, tenantId, limit) {
		if (!curios) return null;
		try {
			const { results } = await curios
				.prepare(
					`SELECT name, message, approved, created_at
					   FROM guestbook_entries
					  WHERE tenant_id = ?
					  ORDER BY created_at DESC
					  LIMIT ?`,
				)
				.bind(tenantId, limit)
				.all<GuestbookRow>();

			const rows = results ?? [];
			if (rows.length === 0) return null;

			// One wrapper around the whole batch: every line here is visitor text, and
			// the note is cheaper and plainer than repeating it per entry.
			const entries = rows
				.map((row) => {
					const state = row.approved === 1 ? "" : " [awaiting approval]";
					const when = row.created_at ? ` (${row.created_at.slice(0, 10)})` : "";
					const body = cutoff(row.message, CURIO_ENTRY_CHARS);
					return `-${when}${state} ${row.name} wrote: ${body}`;
				})
				.join("\n");

			return secureUserContent(
				entries,
				"reading guestbook entries visitors left on the writer's site",
			);
		} catch (cause) {
			console.error("Fireside read_curio: guestbook read failed", cause);
			return null;
		}
	},
};

// ── Polls (curios DB) ───────────────────────────────────────────────────────

interface PollRow {
	id: string;
	question: string;
	options: string;
	status: string;
	close_date: string | null;
}

interface VoteRow {
	poll_id: string;
	selected_options: string;
}

function pollOptions(raw: string): { id: string; text: string }[] {
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(option): option is { id: string; text: string } =>
				typeof option === "object" &&
				option !== null &&
				typeof (option as { id?: unknown }).id === "string" &&
				typeof (option as { text?: unknown }).text === "string",
		);
	} catch {
		return [];
	}
}

function selectedIds(raw: string): string[] {
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

const polls: CurioDefinition = {
	id: "polls",
	async summary({ curios }, tenantId) {
		const total = await count(
			curios,
			"SELECT COUNT(*) AS n FROM polls WHERE tenant_id = ?",
			tenantId,
		);
		return total === 0 ? null : plural(total, "poll", "polls");
	},
	async read({ curios }, tenantId, limit) {
		if (!curios) return null;
		try {
			const { results } = await curios
				.prepare(
					`SELECT id, question, options, status, close_date
					   FROM polls
					  WHERE tenant_id = ?
					  ORDER BY created_at DESC
					  LIMIT ?`,
				)
				.bind(tenantId, limit)
				.all<PollRow>();

			const rows = results ?? [];
			if (rows.length === 0) return null;

			const placeholders = rows.map(() => "?").join(", ");
			const { results: votes } = await curios
				.prepare(
					`SELECT poll_id, selected_options
					   FROM poll_votes
					  WHERE tenant_id = ? AND poll_id IN (${placeholders})`,
				)
				.bind(tenantId, ...rows.map((row) => row.id))
				.all<VoteRow>();

			const tally = new Map<string, number>();
			for (const vote of votes ?? []) {
				for (const optionId of selectedIds(vote.selected_options)) {
					tally.set(optionId, (tally.get(optionId) ?? 0) + 1);
				}
			}

			return rows
				.map((row) => {
					const state = row.status === "closed" ? "closed" : row.status;
					const options = pollOptions(row.options)
						.map((option) => `${option.text} (${tally.get(option.id) ?? 0})`)
						.join(", ");
					return `- "${row.question}" — ${state} — options: ${options || "(none)"}`;
				})
				.join("\n");
		} catch (cause) {
			console.error("Fireside read_curio: polls read failed", cause);
			return null;
		}
	},
};

// ── Timeline (curios DB) ────────────────────────────────────────────────────

interface TimelineRow {
	summary_date: string;
	brief_summary: string | null;
	commit_count: number | null;
}

const timeline: CurioDefinition = {
	id: "timeline",
	async summary({ curios }, tenantId) {
		const days = await count(
			curios,
			"SELECT COUNT(*) AS n FROM timeline_summaries WHERE tenant_id = ?",
			tenantId,
		);
		if (days === 0 || !curios) return null;
		try {
			const row = await curios
				.prepare(
					"SELECT summary_date FROM timeline_summaries WHERE tenant_id = ? ORDER BY summary_date DESC LIMIT 1",
				)
				.bind(tenantId)
				.first<{ summary_date: string }>();
			return row
				? `${plural(days, "day", "days")}, latest ${row.summary_date}`
				: plural(days, "day", "days");
		} catch (cause) {
			console.error("Fireside read_curio: timeline summary failed", cause);
			return plural(days, "day", "days");
		}
	},
	async read({ curios }, tenantId, limit) {
		if (!curios) return null;
		try {
			const { results } = await curios
				.prepare(
					`SELECT summary_date, brief_summary, commit_count
					   FROM timeline_summaries
					  WHERE tenant_id = ?
					  ORDER BY summary_date DESC
					  LIMIT ?`,
				)
				.bind(tenantId, limit)
				.all<TimelineRow>();

			const rows = results ?? [];
			if (rows.length === 0) return null;

			return rows
				.map((row) => {
					const commits =
						row.commit_count && row.commit_count > 0
							? ` — ${plural(row.commit_count, "commit", "commits")}`
							: "";
					const summary = row.brief_summary
						? `: ${cutoff(row.brief_summary, CURIO_ENTRY_CHARS)}`
						: "";
					return `- ${row.summary_date}${commits}${summary}`;
				})
				.join("\n");
		} catch (cause) {
			console.error("Fireside read_curio: timeline read failed", cause);
			return null;
		}
	},
};

const DEFINITIONS: readonly CurioDefinition[] = [gallery, guestbook, polls, timeline];

const NAMES = new Map(CURIOS.map((curio) => [curio.id, curio.name]));

export function createCurioLibrary(
	dbs: CurioDatabases,
	tenantId: string | undefined,
): CurioLibrary {
	if (!tenantId || (!dbs.engine && !dbs.curios)) return NO_CURIOS;

	return {
		async index() {
			const entries = await Promise.all(
				DEFINITIONS.map(async (definition) => {
					try {
						const summary = await definition.summary(dbs, tenantId);
						if (summary === null) return null;
						return {
							id: definition.id,
							name: NAMES.get(definition.id) ?? definition.id,
							summary,
						};
					} catch (cause) {
						console.error(`Fireside read_curio: ${definition.id} summary failed`, cause);
						return null;
					}
				}),
			);
			return entries.filter((entry): entry is CurioEntry => entry !== null);
		},

		async read(id, limit = DEFAULT_CURIO_LIMIT) {
			const definition = DEFINITIONS.find((curio) => curio.id === id);
			if (!definition) return null;
			const bounded = Math.min(Math.max(1, Math.trunc(limit)), CURIO_READ_LIMIT);
			return definition.read(dbs, tenantId, bounded);
		},
	};
}
