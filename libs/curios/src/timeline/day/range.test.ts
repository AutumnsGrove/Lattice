/**
 * Reading a range, not a day (#1928).
 *
 * The backfill reads a season and groups it by date itself, so the cases here
 * are the ones that only a range can get wrong: a commit kept with its own
 * author date rather than being filtered to one day, a thread that belongs to
 * three different dates at once, and a squash-merged pull request whose commit
 * must not be counted beside it.
 */

import { describe, expect, it } from "vitest";
import {
	activityOn,
	createGitHubClient,
	localDateOf,
	mergedCommitKeys,
	threadSinceFor,
	withoutMergedCommits,
	type FetchLike,
	type ThreadRecord,
} from "./fetch";

type Route = (url: URL) => unknown | undefined;

function fakeGitHub(routes: Route[]): { fetch: FetchLike; requests: string[] } {
	const requests: string[] = [];
	const fetchImpl = async (input: string, _init?: RequestInit) => {
		const url = new URL(input);
		requests.push(url.toString());
		for (const route of routes) {
			const data = route(url);
			if (data !== undefined) {
				return new Response(JSON.stringify(data), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
		}
		return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
	};
	return { fetch: fetchImpl, requests };
}

const READ = {
	username: "autumn",
	token: "token",
	delayMs: 0,
} as const;

const TZ = "America/Los_Angeles";

function listRoute(path: string, pageOne: unknown[]): Route {
	return (url) => {
		if (url.pathname !== path) return undefined;
		return url.searchParams.get("page") === "1" ? pageOne : [];
	};
}

function issue(overrides: Record<string, unknown>): Record<string, unknown> {
	return {
		number: 1,
		title: "a thread",
		html_url: "https://github.com/autumn/Lattice/issues/1",
		state: "open",
		created_at: "2026-10-01T12:00:00Z",
		closed_at: null,
		updated_at: "2026-11-21T12:00:00Z",
		comments: 0,
		user: { login: "autumn" },
		...overrides,
	};
}

describe("createGitHubClient commits", () => {
	it("keeps every commit in the range with its own author date", async () => {
		const github = fakeGitHub([
			listRoute("/repos/autumn/Lattice/commits", [
				{
					sha: "aaa",
					parents: [{ sha: "p" }],
					commit: { message: "one", author: { date: "2026-11-02T19:00:00Z" } },
				},
				{
					sha: "bbb",
					parents: [{ sha: "p" }, { sha: "q" }],
					commit: { message: "Merge pull request #4", author: { date: "2026-11-09T19:00:00Z" } },
				},
			]),
		]);

		const client = createGitHubClient({ ...READ, fetch: github.fetch });
		const read = await client.commits("autumn/Lattice", {
			since: "2026-11-01T00:00:00Z",
		});

		expect(read.items.map((commit) => commit.sha)).toEqual(["aaa", "bbb"]);
		expect(read.items.map((commit) => localDateOf(commit.authorDate, TZ))).toEqual([
			"2026-11-02",
			"2026-11-09",
		]);
		expect(read.items[1].merge).toBe(true);
		expect(read.warnings).toEqual([]);
	});

	it("skips the per-commit detail calls when stats are not asked for", async () => {
		const github = fakeGitHub([
			listRoute("/repos/autumn/Lattice/commits", [
				{
					sha: "aaa",
					parents: [{ sha: "p" }],
					commit: { message: "one", author: { date: "2026-11-02T19:00:00Z" } },
				},
			]),
		]);

		const client = createGitHubClient({ ...READ, fetch: github.fetch });
		const read = await client.commits(
			"autumn/Lattice",
			{ since: "2026-11-01T00:00:00Z" },
			{
				stats: false,
			},
		);

		expect(read.items).toHaveLength(1);
		expect(read.items[0].additions).toBe(0);
		expect(github.requests.filter((url) => url.includes("/commits/"))).toEqual([]);
	});
});

describe("createGitHubClient threads", () => {
	it("reads one thread once and keeps every comment date she wrote", async () => {
		const github = fakeGitHub([
			listRoute("/repos/autumn/Lattice/issues", [
				issue({ number: 12 }),
				issue({ number: 13, closed_at: "2026-11-21T12:00:00Z", state: "closed" }),
			]),
			listRoute("/repos/autumn/Lattice/issues/comments", [
				{
					id: 1,
					created_at: "2026-11-05T12:00:00Z",
					issue_url: "https://x/issues/12",
					user: { login: "autumn" },
				},
				{
					id: 2,
					created_at: "2026-11-21T12:00:00Z",
					issue_url: "https://x/issues/12",
					user: { login: "autumn" },
				},
				{
					id: 3,
					created_at: "2026-11-21T12:30:00Z",
					issue_url: "https://x/issues/13",
					user: { login: "crow" },
				},
			]),
		]);

		const client = createGitHubClient({ ...READ, fetch: github.fetch });
		const read = await client.threads("autumn/Lattice", threadSinceFor("2026-11-20"));

		expect(read.items.map((thread) => thread.number)).toEqual([12, 13]);
		expect(read.items[0].herComments).toEqual(["2026-11-05T12:00:00Z", "2026-11-21T12:00:00Z"]);
		// Somebody else's comment is not hers, so it cannot make a day her work.
		expect(read.items[1].herComments).toEqual([]);
	});

	it("drops a thread she never touched, even if the window returned it", async () => {
		const github = fakeGitHub([
			listRoute("/repos/autumn/Lattice/issues", [
				issue({
					number: 9,
					created_at: "2025-01-01T12:00:00Z",
					closed_at: "2025-02-01T12:00:00Z",
					user: { login: "someone-else" },
				}),
			]),
			listRoute("/repos/autumn/Lattice/issues/comments", []),
		]);

		const client = createGitHubClient({ ...READ, fetch: github.fetch });
		const read = await client.threads("autumn/Lattice", threadSinceFor("2026-11-20"));

		expect(read.items).toEqual([]);
	});
});

describe("activityOn", () => {
	const base: ThreadRecord = {
		repo: "Lattice",
		number: 12,
		pull: false,
		author: "autumn",
		title: "a thread",
		url: "https://github.com/autumn/Lattice/issues/12",
		state: "closed",
		createdAt: "2026-11-05T20:00:00Z",
		closedAt: "2026-11-21T23:30:00Z",
		mergedAt: null,
		comments: 3,
		herComments: ["2026-11-10T18:00:00Z", "2026-11-21T23:40:00Z"],
		additions: 0,
		deletions: 0,
		changedFiles: 0,
		mergeCommit: null,
	};

	it("answers for each date in the range separately", () => {
		const asked = (date: string) => activityOn(base, { username: "autumn", date, timezone: TZ });

		expect(asked("2026-11-05")).toEqual(["opened"]);
		expect(asked("2026-11-10")).toEqual(["commented"]);
		// 23:30 UTC on the 21st is 15:30 Pacific, the same day.
		expect(asked("2026-11-21")).toEqual(["closed", "commented"]);
		expect(asked("2026-11-11")).toEqual([]);
	});

	it("calls a merged pull request merged rather than closed", () => {
		const merged: ThreadRecord = {
			...base,
			pull: true,
			mergedAt: "2026-11-21T23:30:00Z",
			herComments: [],
			mergeCommit: "bbb",
		};

		expect(activityOn(merged, { username: "autumn", date: "2026-11-21", timezone: TZ })).toEqual([
			"merged",
		]);
	});

	it("does not credit her with a close somebody else made", () => {
		const notHers: ThreadRecord = { ...base, author: "crow", herComments: [] };

		expect(activityOn(notHers, { username: "autumn", date: "2026-11-21", timezone: TZ })).toEqual(
			[],
		);
	});
});

describe("folding a pull request's own commit", () => {
	it("names the merge, squash or rebase commit a pull request already carries", () => {
		expect(
			mergedCommitKeys([
				{ repo: "Lattice", mergeCommit: "bbb" },
				{ repo: "Lattice", mergeCommit: null },
			]),
		).toEqual(new Set(["Lattice#bbb"]));
	});

	it("drops a squash commit from the day, keeping the pull request as the work", () => {
		const commits = [
			{ repo: "Lattice", sha: "bbb", additions: 40, deletions: 5 },
			{ repo: "Lattice", sha: "ccc", additions: 2, deletions: 0 },
		];

		const kept = withoutMergedCommits(commits, [{ repo: "Lattice", mergeCommit: "bbb" }]);

		expect(kept.map((commit) => commit.sha)).toEqual(["ccc"]);
	});

	it("leaves an unfolded list alone rather than copying it", () => {
		const commits = [{ repo: "Lattice", sha: "aaa", additions: 1, deletions: 1 }];

		expect(withoutMergedCommits(commits, [])).toEqual(commits);
	});
});
