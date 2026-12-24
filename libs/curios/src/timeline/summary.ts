/**
 * The day, written where the site already reads it (#1798, slice 5).
 *
 * `generateDay` writes the run's own record (`timeline_runs` and its entries).
 * This writes the page into the tables the timeline page, the API and every other
 * reader have always used, so the cutover changes who writes a day rather than
 * what a day looks like.
 *
 * It exists because there were two of these and they had drifted: the nightly
 * worker and the Arbor `generate` route each carried their own copy of the same
 * three upserts (decision 61). After the cutover both call this, so a column
 * added here cannot be a column forgotten there.
 *
 * Two fields this used to write are gone with the columns behind them (#1925):
 *
 * - `context_brief` and `detected_focus` were keyword matches over commit prose
 *   (#1798). The new path has the actual day — commits, pull requests, issues —
 *   and nothing on the page read those two, so a guess there only made the row
 *   look more certain than it was.
 * - `focus_streak` was written as 1 whenever a day continued another. The site
 *   rendered it as "Day N of X" only from 2 upward, so the new path could never
 *   show it, and the badge it fed is gone too.
 *
 * `continuation_of` stays: `mark_continuation` is the real thing, and it is the
 * honest version of what the streak was trying to guess.
 */

import type { TimelineDay } from "./day/types";
import type { SerializedPage } from "./recipe/serialize";
import type { GutterComment } from "./voices/types";

export interface DaySummaryInput {
	tenantId: string;
	/** The day being written, `YYYY-MM-DD`. */
	date: string;
	/** The day as the recipe was handed it, for the counts and the repos. */
	day: TimelineDay;
	/** The serialized page: the headline, the markdown, the vines. */
	page: SerializedPage;
	/** The model that answered the day, which a fallback can change. */
	model: string;
	/** The tenant's voice preset id, as stored on the config row. */
	voice: string;
	/** The run's spend, when the caller knows it. */
	usage?: { inputTokens: number; outputTokens: number; cost: number };
}

/** What a stored day contributes to the heatmap and the usage log. */
interface Totals {
	commits: number;
	additions: number;
	deletions: number;
	repos: string[];
	/** Pull requests and issues worked on the day (#1928). */
	pullsOpened: number;
	pullsMerged: number;
	issuesOpened: number;
	issuesClosed: number;
}

/**
 * The day's counts.
 *
 * `commits` is the count after the fold, so a pull request's own merge, squash or
 * rebase commit is not counted here beside the pull request — it is counted as
 * `pullsMerged` instead. A thread that was only commented on counts zero: a
 * comment is the day's work in the prose, and a column that counted it would
 * need a fifth number nobody asked for.
 */
function totalsOf(day: TimelineDay): Totals {
	const did = (threads: readonly { activity: readonly string[] }[], what: string): number =>
		threads.filter((thread) => thread.activity.includes(what)).length;

	return {
		commits: day.commits.length,
		repos: [...day.repos],
		additions: day.commits.reduce((sum, commit) => sum + (commit.additions ?? 0), 0),
		deletions: day.commits.reduce((sum, commit) => sum + (commit.deletions ?? 0), 0),
		pullsOpened: did(day.pulls, "opened"),
		pullsMerged: did(day.pulls, "merged"),
		issuesOpened: did(day.issues, "opened"),
		issuesClosed: did(day.issues, "closed"),
	};
}

/**
 * Write one day: the summary row, the activity row, the usage row.
 *
 * Batched so the three land together — a summary without its activity row is a
 * day that appears in the timeline and nowhere on the heatmap. A failure throws;
 * the caller is the only place that can decide what a day without a page means.
 */
export async function writeDaySummary(db: D1Database, input: DaySummaryInput): Promise<void> {
	const totals = totalsOf(input.day);
	const usage = input.usage;

	await db.batch([
		db
			.prepare(
				`INSERT INTO timeline_summaries (
          id,
          tenant_id,
          summary_date,
          brief_summary,
          detailed_timeline,
          gutter_content,
          commit_count,
          repos_active,
          total_additions,
          total_deletions,
          ai_model,
          ai_cost,
          input_tokens,
          output_tokens,
          voice_preset,
          continuation_of,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%s', 'now'))
        ON CONFLICT(tenant_id, summary_date) DO UPDATE SET
          brief_summary = excluded.brief_summary,
          detailed_timeline = excluded.detailed_timeline,
          gutter_content = excluded.gutter_content,
          commit_count = excluded.commit_count,
          repos_active = excluded.repos_active,
          total_additions = excluded.total_additions,
          total_deletions = excluded.total_deletions,
          ai_model = excluded.ai_model,
          ai_cost = excluded.ai_cost,
          input_tokens = excluded.input_tokens,
          output_tokens = excluded.output_tokens,
          voice_preset = excluded.voice_preset,
          continuation_of = excluded.continuation_of,
          created_at = strftime('%s', 'now')`,
			)
			.bind(
				`${input.tenantId}-${input.date}`,
				input.tenantId,
				input.date,
				input.page.brief,
				input.page.markdown,
				JSON.stringify(input.page.gutter satisfies GutterComment[]),
				totals.commits,
				JSON.stringify(totals.repos),
				totals.additions,
				totals.deletions,
				input.model,
				usage?.cost ?? 0,
				usage?.inputTokens ?? 0,
				usage?.outputTokens ?? 0,
				input.voice,
				input.page.continuation?.day ?? null,
			),

		db
			.prepare(
				`INSERT INTO timeline_activity (
          tenant_id,
          activity_date,
          commit_count,
          repos_active,
          lines_added,
          lines_deleted,
          pulls_opened,
          pulls_merged,
          issues_opened,
          issues_closed
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, activity_date) DO UPDATE SET
          commit_count = excluded.commit_count,
          repos_active = excluded.repos_active,
          lines_added = excluded.lines_added,
          lines_deleted = excluded.lines_deleted,
          pulls_opened = excluded.pulls_opened,
          pulls_merged = excluded.pulls_merged,
          issues_opened = excluded.issues_opened,
          issues_closed = excluded.issues_closed`,
			)
			.bind(
				input.tenantId,
				input.date,
				totals.commits,
				JSON.stringify(totals.repos),
				totals.additions,
				totals.deletions,
				totals.pullsOpened,
				totals.pullsMerged,
				totals.issuesOpened,
				totals.issuesClosed,
			),

		db
			.prepare(
				`INSERT INTO timeline_ai_usage (
          tenant_id,
          used_at,
          model,
          input_tokens,
          output_tokens,
          cost_usd
        ) VALUES (?, strftime('%s', 'now'), ?, ?, ?, ?)`,
			)
			.bind(
				input.tenantId,
				input.model,
				usage?.inputTokens ?? 0,
				usage?.outputTokens ?? 0,
				usage?.cost ?? 0,
			),
	]);
}
