/**
 * Totalling a range by day (#1928).
 *
 * The cases here are the ones a backfill gets wrong when it counts commits: a
 * pull request that arrives as six commits, a squash that arrives as one, a night
 * that is two dates at once depending on which clock you ask, and a thread that
 * belongs to three dates without being three threads.
 */

import { describe, expect, it } from "vitest";
import { tallyDays } from "./tally";
import type { DayCommit } from "./types";
import type { ThreadRecord } from "./fetch";

const TZ = "America/Los_Angeles";

function commit(overrides: Partial<DayCommit> & { sha: string }): DayCommit {
	return {
		repo: "Lattice",
		message: `commit ${overrides.sha}`,
		authorDate: "2026-11-21T12:00:00Z",
		additions: 10,
		deletions: 1,
		merge: false,
		...overrides,
	};
}

function thread(overrides: Partial<ThreadRecord> & { number: number }): ThreadRecord {
	return {
		repo: "Lattice",
		pull: false,
		author: "autumn",
		title: "a thread",
		url: `https://github.com/autumn/Lattice/issues/${overrides.number}`,
		state: "open",
		createdAt: "2026-11-21T12:00:00Z",
		closedAt: null,
		mergedAt: null,
		comments: 0,
		herComments: [],
		additions: 0,
		deletions: 0,
		changedFiles: 0,
		mergeCommit: null,
		...overrides,
	};
}

const OPTIONS = { username: "autumn", timezone: TZ } as const;

function tally(
	commits: DayCommit[],
	threads: ThreadRecord[],
	range: { start: string; end: string } | null = null,
) {
	return tallyDays(commits, threads, { ...OPTIONS, range });
}

describe("tallyDays", () => {
	it("groups commits by the local date they were authored on", () => {
		const days = tally(
			[
				// 23:30 Pacific on the 21st is the 22nd in UTC, and it is the 21st here.
				commit({ sha: "a", authorDate: "2026-11-22T07:30:00Z", additions: 5, deletions: 2 }),
				commit({ sha: "b", authorDate: "2026-11-21T18:00:00Z", additions: 3, deletions: 0 }),
				commit({ sha: "c", authorDate: "2026-11-19T18:00:00Z", additions: 1, deletions: 1 }),
			],
			[],
		);

		expect(days.map((day) => [day.date, day.commits, day.additions, day.deletions])).toEqual([
			["2026-11-19", 1, 1, 1],
			["2026-11-21", 2, 8, 2],
		]);
	});

	it("counts a pull request instead of the commits it arrived as", () => {
		// The way a merge commit lands: four branch commits, then the merge itself.
		const days = tally(
			[
				commit({ sha: "c1" }),
				commit({ sha: "c2" }),
				commit({ sha: "c3" }),
				commit({ sha: "c4" }),
				commit({ sha: "merged", merge: true, additions: 0, deletions: 0 }),
			],
			[
				thread({
					number: 40,
					pull: true,
					state: "closed",
					closedAt: "2026-11-21T20:00:00Z",
					mergedAt: "2026-11-21T20:00:00Z",
					mergeCommit: "merged",
				}),
			],
		);

		expect(days).toHaveLength(1);
		expect(days[0].pullsMerged).toBe(1);
		// The merge commit is the pull request's own; the four commits are its work.
		expect(days[0].commits).toBe(4);
	});

	it("counts a squash merge as the pull request and not as a commit", () => {
		const days = tally(
			[commit({ sha: "squashed", additions: 40, deletions: 5 })],
			[
				thread({
					number: 41,
					pull: true,
					state: "closed",
					closedAt: "2026-11-21T20:00:00Z",
					mergedAt: "2026-11-21T20:00:00Z",
					mergeCommit: "squashed",
				}),
			],
		);

		expect(days[0].commits).toBe(0);
		expect(days[0].additions).toBe(0);
		expect(days[0].pullsMerged).toBe(1);
	});

	it("counts one thread on each date it did something", () => {
		const days = tally(
			[],
			[
				thread({
					number: 12,
					createdAt: "2026-11-05T20:00:00Z",
					closedAt: "2026-11-21T23:30:00Z",
					state: "closed",
					herComments: ["2026-11-10T18:00:00Z"],
				}),
			],
		);

		expect(days.map((day) => [day.date, day.issuesOpened, day.issuesClosed, day.commits])).toEqual([
			["2026-11-05", 1, 0, 0],
			// A comment is on the page, and is not one of the four counts.
			["2026-11-10", 0, 0, 0],
			//
			["2026-11-21", 0, 1, 0],
		]);
	});

	it("counts a pull request opened and merged on the same day as both", () => {
		const days = tally(
			[],
			[
				thread({
					number: 7,
					pull: true,
					createdAt: "2026-11-21T16:00:00Z",
					closedAt: "2026-11-21T21:00:00Z",
					mergedAt: "2026-11-21T21:00:00Z",
				}),
			],
		);

		expect(days).toHaveLength(1);
		expect(days[0].pullsOpened).toBe(1);
		expect(days[0].pullsMerged).toBe(1);
	});

	it("does not count a pull request closed without merging as a merged one", () => {
		const days = tally(
			[],
			[
				thread({
					number: 8,
					pull: true,
					state: "closed",
					closedAt: "2026-11-21T21:00:00Z",
				}),
			],
		);

		expect(days[0].pullsMerged).toBe(0);
		// Nor does it land in the issue column: a pull request is not an issue.
		expect(days[0].issuesClosed).toBe(0);
	});

	it("does not credit her with somebody else's close", () => {
		const days = tally(
			[],
			[
				thread({
					number: 9,
					author: "crow",
					state: "closed",
					closedAt: "2026-11-21T21:00:00Z",
					createdAt: "2026-10-01T12:00:00Z",
				}),
			],
		);

		expect(days).toEqual([]);
	});

	it("drops a date outside the range the read was for", () => {
		const days = tally(
			[
				commit({ sha: "old", authorDate: "2026-01-05T12:00:00Z" }),
				commit({ sha: "inside", authorDate: "2026-11-21T12:00:00Z" }),
			],
			[
				thread({
					number: 12,
					createdAt: "2026-01-05T20:00:00Z",
					closedAt: "2026-11-21T21:00:00Z",
					state: "closed",
				}),
			],
			{ start: "2026-11-01", end: "2026-11-30" },
		);

		expect(days.map((day) => day.date)).toEqual(["2026-11-21"]);
		// The close inside the range still counts; only the opening was dropped.
		expect(days[0].issuesClosed).toBe(1);
		expect(days[0].issuesOpened).toBe(0);
	});

	it("reads the repos the day touched from both halves", () => {
		const days = tally(
			[commit({ sha: "a", repo: "Sentinel" })],
			[thread({ number: 1, repo: "Lattice" })],
		);

		expect(days[0].repos).toEqual(["Lattice", "Sentinel"]);
	});

	it("counts one commit once when two reads return it", () => {
		const days = tally([commit({ sha: "a" }), commit({ sha: "a" })], []);

		expect(days[0].commits).toBe(1);
	});

	it("says nothing about a quiet range", () => {
		expect(tally([], [])).toEqual([]);
	});
});
