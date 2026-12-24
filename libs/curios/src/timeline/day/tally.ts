/**
 * What a range of GitHub activity adds up to, per day (#1928).
 *
 * The nightly run writes one day, so `writeDaySummary` counts one day. A
 * backfill reads a season and needs the same answer for every date in it, which
 * is what this does: commits grouped by the date they were *authored* on, in the
 * tenant's timezone, and threads counted on every date inside the range that
 * they were opened, merged, closed or commented on.
 *
 * It is the same arithmetic the day uses, deliberately — `activityOn` decides
 * what a thread did on a date, and `mergedCommitKeys` decides which commits a
 * pull request already accounts for. If this drifted from the day, a backfilled
 * March would disagree with a night in March about how March went.
 *
 * Two rules worth stating because they were bugs in the fetcher this replaced:
 *
 * - **A pull request is not its commits.** A pull request merged with a merge
 *   commit is one pull request; the merge commit is the pull request's diff in
 *   commit form, so it is subtracted from the day's commits. A squash merge is
 *   the same trade — the squash commit *is* the pull request — which is why the
 *   fold is by `merge_commit_sha` and not by counting parents.
 * - **A date is a local calendar date.** Commit timestamps are UTC and so is
 *   every GitHub timestamp; a commit at 23:30 Pacific is the next day in UTC, and
 *   a backfill that dated it by its UTC string would put a night's work on
 *   tomorrow.
 */

import { activityOn, localDateOf } from "./fetch";
import type { ThreadRecord } from "./fetch";
import type { DayCommit } from "./types";

/** One date's totals: the shape `timeline_activity` stores. */
export interface DayTally {
	date: string;
	/** Commits after the fold: a pull request's own merge is not counted here. */
	commits: number;
	additions: number;
	deletions: number;
	/** Short repo names with activity on the date, sorted. */
	repos: string[];
	pullsOpened: number;
	pullsMerged: number;
	issuesOpened: number;
	issuesClosed: number;
}

export interface TallyOptions {
	/** The tenant's GitHub login, so a close by somebody else is not her day's work. */
	username: string;
	/** The zone a date is measured in, such as `America/Los_Angeles`. */
	timezone: string;
	/**
	 * The range being read, `YYYY-MM-DD`. Given, a date outside it is dropped:
	 * reading threads needs a `since` with slack, and a thread opened last year
	 * must not create a row for last year.
	 */
	range?: { start: string; end: string } | null;
}

interface Accumulator {
	repos: Set<string>;
	/** Commits by `repo#sha`, so the same commit read twice is still one commit. */
	commits: Map<string, { additions: number; deletions: number }>;
	/** Commits a merged pull request already accounts for, by `repo#sha`. */
	folded: Set<string>;
	pullsOpened: number;
	pullsMerged: number;
	issuesOpened: number;
	issuesClosed: number;
}

/**
 * The range, as days, oldest first.
 *
 * Days with nothing on them are absent rather than zero — the heatmap colours a
 * missing date the same as a quiet one, and a row of zeroes for every day since
 * the account was created is a lot of rows that say nothing.
 */
export function tallyDays(
	commits: readonly DayCommit[],
	threads: readonly ThreadRecord[],
	options: TallyOptions,
): DayTally[] {
	const days = new Map<string, Accumulator>();
	const inRange = (date: string): boolean =>
		options.range === null ||
		options.range === undefined ||
		(date >= options.range.start && date <= options.range.end);

	const bucket = (date: string): Accumulator => {
		let day = days.get(date);
		if (day === undefined) {
			day = {
				repos: new Set<string>(),
				commits: new Map(),
				folded: new Set<string>(),
				pullsOpened: 0,
				pullsMerged: 0,
				issuesOpened: 0,
				issuesClosed: 0,
			};
			days.set(date, day);
		}
		return day;
	};

	for (const commit of commits) {
		const date = localDateOf(commit.authorDate, options.timezone);
		if (!inRange(date)) continue;
		const day = bucket(date);
		if (day.commits.has(`${commit.repo}#${commit.sha}`)) continue;
		day.commits.set(`${commit.repo}#${commit.sha}`, {
			additions: commit.additions ?? 0,
			deletions: commit.deletions ?? 0,
		});
		day.repos.add(commit.repo);
	}

	for (const thread of threads) {
		for (const date of datesOf(thread, options, inRange)) {
			const activity = activityOn(thread, {
				username: options.username,
				date,
				timezone: options.timezone,
			});
			if (activity.length === 0) continue;

			const day = bucket(date);
			day.repos.add(thread.repo);

			if (thread.pull) {
				if (activity.includes("opened")) day.pullsOpened++;
				if (activity.includes("merged")) {
					day.pullsMerged++;
					if (thread.mergeCommit !== null) {
						day.folded.add(`${thread.repo}#${thread.mergeCommit}`);
					}
				}
			} else {
				if (activity.includes("opened")) day.issuesOpened++;
				if (activity.includes("closed")) day.issuesClosed++;
			}
		}
	}

	return [...days.entries()]
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([date, day]) => {
			const kept = [...day.commits].filter(([key]) => !day.folded.has(key));
			return {
				date,
				commits: kept.length,
				additions: kept.reduce((sum, [, lines]) => sum + lines.additions, 0),
				deletions: kept.reduce((sum, [, lines]) => sum + lines.deletions, 0),
				repos: [...day.repos].sort(),
				pullsOpened: day.pullsOpened,
				pullsMerged: day.pullsMerged,
				issuesOpened: day.issuesOpened,
				issuesClosed: day.issuesClosed,
			};
		});
}

/**
 * Every local date inside the range that this thread touched.
 *
 * A thread can belong to three dates at once — opened one day, commented on
 * another, closed on a third — which is why the read keeps the timestamps
 * instead of deciding a day.
 */
function datesOf(
	thread: ThreadRecord,
	options: TallyOptions,
	inRange: (date: string) => boolean,
): string[] {
	const seen = new Set<string>();
	for (const iso of [thread.createdAt, thread.closedAt, ...thread.herComments]) {
		if (iso === null) continue;
		const date = localDateOf(iso, options.timezone);
		if (inRange(date)) seen.add(date);
	}
	return [...seen];
}
