/**
 * Fetching GitHub (#1798, slice 1; #1928 made it a range read).
 *
 * One client, three reads — the repos she owns, a window of commits, and the
 * issues and pull requests touched in a window — and then the pure functions
 * that decide what happened on one calendar day. Nothing here talks to a model
 * and nothing writes: the result is plain JSON, which is what the record keeps
 * and what the recipe's `setup` receives.
 *
 * The split exists because there were three copies of this code (#1798 retired
 * two, #1928 the last one, the Arbors' backfill route). The backfill cannot
 * call `fetchTimelineDay` — that is per day, and one commit-detail call per
 * commit across a ninety-day range is an order of magnitude more GitHub calls
 * than a backfill needs — but it can read the same way and then group by date
 * itself. So the reads are range reads and the day is a range of one day.
 *
 * Four rules the code keeps to, each of which was a bug somewhere else first:
 *
 * - **A day is a local calendar day.** GitHub reports UTC timestamps, so every
 *   item is attributed by formatting its timestamp in the tenant's timezone
 *   (`localDateOf`, and `activityOn` for threads). Commits are the careful case:
 *   GitHub's `since`/`until` filter on *committer* date, so the query is widened
 *   by a few days and the caller filters on *author* date — otherwise a commit
 *   written today and merged tomorrow vanishes from both days. The backfill
 *   groups by the same `localDateOf`, so a backfilled day and a nightly day
 *   count the same commits.
 * - **A pull request carries its own merge.** A merge, squash or rebase commit
 *   is the pull request's diff in commit form. Counting it as a commit too
 *   would put the same work on the page twice, so the commit is folded into the
 *   pull request (`mergedCommitKeys`) and only git housekeeping merges are left
 *   flagged as commits.
 * - **A repo that fails does not lose the day.** Repo discovery failing throws,
 *   because there is nothing to fetch; a single repo's failure becomes a
 *   `DayWarning` and the rest of the day survives. The record is an audit
 *   trail, so a gap in it is written down rather than smoothed over.
 * - **A thread is read once per window, not once per day.** The list endpoints
 *   take a `since` and return everything updated after it, so a ninety-day
 *   backfill reads one page set per repo and interprets it per date, instead of
 *   ninety round trips for the same rows.
 *
 * Pull requests and issues are read from the repos she owns (`/users/{u}/repos`).
 * Contributions to other people's repos are #1803, deliberately not here yet.
 */

import type { DayActivity, DayCommit, DayIssue, DayPull, DayWarning, TimelineDay } from "./types";

/** The same shape as the global `fetch`, injectable so tests can fake GitHub. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Options that do not depend on a day: who is reading, and how patiently. */
export interface GitHubReadOptions {
	/** The GitHub login whose work this is: the commit author filter, and whose comments count. */
	username: string;
	token: string;
	fetch?: FetchLike;
	/** Pause between repos, to stay clear of secondary rate limits. Default 100ms. */
	delayMs?: number;
	/** Pages one list endpoint may return before it gives up with a warning. Default 10. */
	maxPages?: number;
	userAgent?: string;
}

/** Reading one day, which is a range read plus the day it is being read for. */
export interface DayFetchOptions extends GitHubReadOptions {
	/** The day, `YYYY-MM-DD` in `timezone`. */
	date: string;
	/** IANA timezone the day is measured in, such as `America/Los_Angeles`. */
	timezone: string;
	/** Repos to read, by short name. Omit for every repo she owns. */
	include?: readonly string[] | null;
	/** Repos to leave out, by short name. */
	exclude?: readonly string[] | null;
	/**
	 * Short repo names already known to have activity (the nightly fast path, from
	 * `timeline_activity.repos_active`). Given, discovery is skipped.
	 */
	repos?: readonly string[] | null;
}

/** A window of GitHub history, as ISO 8601 bounds. Both are passed through as-is. */
export interface ReadWindow {
	since: string;
	until?: string | null;
}

/** What one read returned, and where it had to stop. */
export interface GitHubRead<T> {
	items: T[];
	warnings: DayWarning[];
	/** True when the page cap was hit with more left to read. */
	capped: boolean;
}

/**
 * One issue or pull request, read once for a window so any date inside it can
 * ask what happened. Everything a day needs is already answered here; deciding
 * *which* day is `activityOn`'s job.
 */
export interface ThreadRecord {
	repo: string;
	number: number;
	/** True for a pull request, false for an issue. */
	pull: boolean;
	/** The GitHub login that opened it, so a close by somebody else is not her work. */
	author: string;
	title: string;
	url: string;
	state: "open" | "closed";
	createdAt: string;
	closedAt: string | null;
	/** Set only for a pull request that merged; the reason `closedAt` means "merged". */
	mergedAt: string | null;
	/** How many comments the thread carries, for `get_issue_thread` to be worth calling. */
	comments: number;
	/** When she commented in the window, ISO 8601. Empty when she did not. */
	herComments: string[];
	/** A merged pull request's diff. Zero for anything else. */
	additions: number;
	deletions: number;
	changedFiles: number;
	/**
	 * The commit this pull request produced — the merge, squash or last rebased
	 * commit. It is *not* listed in the day's commits: the pull request carries its
	 * diff, so counting both would count the same work twice.
	 */
	mergeCommit: string | null;
}

/**
 * The GitHub reads, as one object.
 *
 * `repos` throws, because discovery failing leaves nothing to read. The two
 * window reads return their warnings instead of throwing per page, and a caller
 * that cannot read one repo at all (a 404, a 500) catches and writes down the
 * repo.
 */
export interface GitHubClient {
	/** Repos she owns, forks removed, in GitHub's pushed order. */
	repos(): Promise<GitHubRead<string>>;
	/**
	 * Commits she authored in the window, with their line counts unless `stats`
	 * is false. Unfiltered by day: the author date is on every item, and the
	 * caller decides which date it belongs to.
	 */
	commits(
		fullName: string,
		window: ReadWindow,
		options?: { stats?: boolean },
	): Promise<GitHubRead<DayCommit>>;
	/** Issues and pull requests touched since `since`, with merged pull details read. */
	threads(fullName: string, since: string): Promise<GitHubRead<ThreadRecord>>;
	/** The pause between repos, so a caller looping over many can keep it. */
	readonly delayMs: number;
}

const API_BASE = "https://api.github.com";
const DEFAULT_USER_AGENT = "Lattice-Timeline-Day";
const PER_PAGE = 100;
const DEFAULT_MAX_PAGES = 10;
const DEFAULT_DELAY_MS = 100;
const STATS_CONCURRENCY = 5;

/**
 * How many days of merge/rebase lag to absorb on each side of the target date.
 * GitHub's commit list filters on committer date, so this is what keeps a commit
 * written today and merged tomorrow from vanishing; the author-date filter then
 * narrows the result back to the one day.
 */
const AUTHOR_DATE_WINDOW_DAYS = 3;

/** Slack on the `since` bound for issue and comment lists, filtered locally after. */
const SINCE_SLACK_DAYS = 2;

/** GitHub answered with something other than 200. */
export class GitHubRequestError extends Error {
	readonly status: number;
	readonly url: string;

	constructor(status: number, url: string) {
		super(`GitHub answered ${status} for ${url}`);
		this.name = "GitHubRequestError";
		this.status = status;
		this.url = url;
	}
}

/**
 * The commits that could belong to `date`, widened for merge and rebase lag.
 *
 * Both bounds are committer-date bounds, so a commit whose author date is the
 * target day but which landed days later is still returned; the caller's
 * author-date check is what narrows it.
 */
export function commitWindowFor(date: string): ReadWindow {
	const target = Date.parse(`${date}T00:00:00Z`);
	return {
		since: new Date(target - AUTHOR_DATE_WINDOW_DAYS * 86_400_000).toISOString(),
		until: new Date(target + (AUTHOR_DATE_WINDOW_DAYS + 1) * 86_400_000).toISOString(),
	};
}

/**
 * The `since` an issue or comment list needs to cover `date`.
 *
 * Slack on both sides of the day, because a close or a comment posted near
 * midnight local time is earlier in UTC. Everything is filtered on the real
 * timestamp afterwards, so a wider window costs calls, not correctness.
 */
export function threadSinceFor(date: string): string {
	const target = Date.parse(`${date}T00:00:00Z`);
	return new Date(target - SINCE_SLACK_DAYS * 86_400_000).toISOString();
}

/**
 * Read one day of GitHub activity.
 *
 * Throws only when the day cannot be read at all — a bad date, or repo discovery
 * failing. Everything narrower is a `DayWarning` on the result.
 */
export async function fetchTimelineDay(options: DayFetchOptions): Promise<TimelineDay> {
	if (!isCalendarDay(options.date)) {
		throw new TypeError(`a day is YYYY-MM-DD, not "${options.date.slice(0, 40)}"`);
	}
	// Checked once, and thrown, because an unusable timezone makes every timestamp
	// unattributable: a day that reads as empty would look like a quiet day rather
	// than a broken configuration.
	assertTimezone(options.timezone);

	const client = createGitHubClient(options);
	const warnings: DayWarning[] = [];

	let fullNames: string[];
	if (options.repos !== null && options.repos !== undefined && options.repos.length > 0) {
		fullNames = options.repos.map((name) => `${options.username}/${name}`);
	} else {
		const discovered = await client.repos();
		warnings.push(...discovered.warnings);
		fullNames = [...discovered.items].sort(compare);
	}

	fullNames = fullNames.filter((fullName) => passesFilters(shortName(fullName), options));

	const commits: DayCommit[] = [];
	const pulls: DayPull[] = [];
	const issues: DayIssue[] = [];

	for (const fullName of fullNames) {
		const repo = shortName(fullName);

		try {
			const read = await client.commits(fullName, commitWindowFor(options.date));
			warnings.push(...read.warnings);
			commits.push(...read.items.filter((commit) => onDay(commit.authorDate, options)));
		} catch (error) {
			warnings.push(warningFor(repo, "commits", error));
		}

		try {
			const read = await client.threads(fullName, threadSinceFor(options.date));
			warnings.push(...read.warnings);
			for (const thread of read.items) {
				const activity = activityOn(thread, options);
				if (activity.length === 0) continue;
				if (thread.pull) pulls.push(dayPullOf(thread, activity));
				else issues.push(dayIssueOf(thread, activity));
			}
		} catch (error) {
			warnings.push(warningFor(repo, "pull requests and issues", error));
		}

		if (fullNames.length > 1) {
			await pause(client.delayMs);
		}
	}

	const day: TimelineDay = {
		date: options.date,
		timezone: options.timezone,
		githubUsername: options.username,
		repos: [],
		commits: sortCommits(uniqueCommits(commits)),
		pulls: sortByNumber(pulls),
		issues: sortByNumber(issues),
		warnings,
	};

	day.commits = withoutMergedCommits(day.commits, day.pulls);

	const active = new Set<string>();
	for (const commit of day.commits) active.add(commit.repo);
	for (const pull of day.pulls) active.add(pull.repo);
	for (const issue of day.issues) active.add(issue.repo);
	day.repos = [...active].sort(compare);

	return day;
}

/**
 * What one thread did on the day, as the day page reads it.
 *
 * Opening and closing are attributed only to the author, so a close by somebody
 * else in her repo is not her day's work. A merge is attributed to the author
 * too: in her own repos her pull requests are merged by her or by an automatic
 * merge, and both are the day's outcome. A comment is activity whoever wrote the
 * issue — commenting on somebody else's thread is work.
 */
export function activityOn(
	thread: ThreadRecord,
	day: { username: string; date: string; timezone: string },
): DayActivity[] {
	const activity: DayActivity[] = [];
	const hers = thread.author === day.username;

	if (hers && localDateOf(thread.createdAt, day.timezone) === day.date) {
		activity.push("opened");
	}
	if (hers && thread.closedAt !== null && localDateOf(thread.closedAt, day.timezone) === day.date) {
		activity.push(thread.mergedAt !== null ? "merged" : "closed");
	}
	if (thread.herComments.some((iso) => localDateOf(iso, day.timezone) === day.date)) {
		activity.push("commented");
	}
	return activity;
}

/** The day-shaped pull request, from a thread and the activity `activityOn` found. */
export function dayPullOf(thread: ThreadRecord, activity: DayActivity[]): DayPull {
	return {
		repo: thread.repo,
		number: thread.number,
		title: thread.title,
		url: thread.url,
		activity,
		state: thread.state,
		merged: thread.mergedAt !== null,
		createdAt: thread.createdAt,
		closedAt: thread.closedAt,
		mergedAt: thread.mergedAt,
		comments: thread.comments,
		additions: thread.additions,
		deletions: thread.deletions,
		changedFiles: thread.changedFiles,
		mergeCommit: thread.mergeCommit,
	};
}

/** The day-shaped issue, from a thread and the activity `activityOn` found. */
export function dayIssueOf(thread: ThreadRecord, activity: DayActivity[]): DayIssue {
	return {
		repo: thread.repo,
		number: thread.number,
		title: thread.title,
		url: thread.url,
		activity,
		state: thread.state,
		createdAt: thread.createdAt,
		closedAt: thread.closedAt,
		comments: thread.comments,
	};
}

/**
 * The commits a set of pull requests already accounts for, keyed `repo#sha`.
 *
 * A merge, squash or rebase commit is the pull request's diff in commit form.
 * Whoever wants to count work rather than commits subtracts these first, so a
 * pull request merged today is one pull request and not one pull request plus
 * its commits (#1928: the backfill counted raw commits, so a five-commit pull
 * request was a five-commit day).
 */
export function mergedCommitKeys(
	pulls: readonly { repo: string; mergeCommit: string | null }[],
): Set<string> {
	const keys = new Set<string>();
	for (const pull of pulls) {
		if (pull.mergeCommit !== null) keys.add(`${pull.repo}#${pull.mergeCommit}`);
	}
	return keys;
}

/**
 * Drop the commits a merged pull request already carries.
 *
 * What is left is git housekeeping — `Merge branch 'main' into feat/x` — which
 * the model may skip and which nobody pressed a button to produce.
 */
export function withoutMergedCommits<T extends { repo: string; sha: string }>(
	commits: readonly T[],
	pulls: readonly { repo: string; mergeCommit: string | null }[],
): T[] {
	const folded = mergedCommitKeys(pulls);
	if (folded.size === 0) return [...commits];
	return commits.filter((commit) => !folded.has(`${commit.repo}#${commit.sha}`));
}

// =============================================================================
// Client
// =============================================================================

interface Client {
	username: string;
	token: string;
	fetch: FetchLike;
	userAgent: string;
	maxPages: number;
	delayMs: number;
}

/** Build the reads. One client per run, so the pause and the page cap are set once. */
export function createGitHubClient(options: GitHubReadOptions): GitHubClient {
	// `fetch` must be called with the global as its receiver. Under workerd, a
	// detached `globalThis.fetch(...)` throws "Illegal invocation", so the platform
	// function is bound rather than copied. Found by running the comparison route on
	// a deployed worker, which no test could have told us.
	const fetchImpl = options.fetch ?? (globalThis.fetch?.bind(globalThis) as FetchLike | undefined);
	if (typeof fetchImpl !== "function") {
		throw new Error("no fetch is available; pass one as `fetch`");
	}
	const client: Client = {
		username: options.username,
		token: options.token,
		fetch: fetchImpl,
		userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
		maxPages: options.maxPages ?? DEFAULT_MAX_PAGES,
		delayMs: options.delayMs ?? DEFAULT_DELAY_MS,
	};

	return {
		delayMs: client.delayMs,
		repos: () => discoverRepos(client),
		commits: (fullName, window, readOptions) =>
			fetchRepoCommits(client, fullName, window, readOptions),
		threads: (fullName, since) => fetchRepoThreads(client, fullName, since),
	};
}

async function getJson<T>(client: Client, url: string): Promise<T> {
	const response = await client.fetch(url, {
		headers: {
			Authorization: `Bearer ${client.token}`,
			Accept: "application/vnd.github.v3+json",
			"User-Agent": client.userAgent,
		},
	});
	if (!response.ok) {
		throw new GitHubRequestError(response.status, url);
	}
	return (await response.json()) as T;
}

interface Page<T> {
	items: T[];
	/** True when the page cap was reached with more to read. */
	capped: boolean;
}

async function getPages<T>(client: Client, base: URL): Promise<Page<T>> {
	const items: T[] = [];
	for (let page = 1; page <= client.maxPages; page++) {
		const url = new URL(base.toString());
		url.searchParams.set("per_page", String(PER_PAGE));
		url.searchParams.set("page", String(page));
		const batch = await getJson<T[]>(client, url.toString());
		items.push(...batch);
		if (batch.length < PER_PAGE) {
			return { items, capped: false };
		}
	}
	return { items, capped: true };
}

// =============================================================================
// Repos
// =============================================================================

interface GitHubRepo {
	name: string;
	full_name: string;
	fork: boolean;
}

async function discoverRepos(client: Client): Promise<GitHubRead<string>> {
	const url = new URL(`${API_BASE}/users/${encodeURIComponent(client.username)}/repos`);
	url.searchParams.set("sort", "pushed");
	url.searchParams.set("type", "owner");

	const { items, capped } = await getPages<GitHubRepo>(client, url);
	const warnings: DayWarning[] = [];
	if (capped) {
		warnings.push({
			repo: null,
			message: `repo discovery stopped after ${client.maxPages} pages; some repos were not read`,
		});
	}

	// GitHub's pushed order is kept: a caller that limits how many repos it reads
	// means the ones worked on most recently, not the ones that sort first.
	return {
		items: items.filter((repo) => !repo.fork).map((repo) => repo.full_name),
		warnings,
		capped,
	};
}

function passesFilters(shortRepoName: string, options: DayFetchOptions): boolean {
	if (options.include && options.include.length > 0 && !options.include.includes(shortRepoName)) {
		return false;
	}
	if (options.exclude && options.exclude.includes(shortRepoName)) {
		return false;
	}
	return true;
}

// =============================================================================
// Commits
// =============================================================================

interface GitHubCommit {
	sha: string;
	parents?: { sha: string }[];
	commit: {
		message: string;
		author: { date: string };
	};
	stats?: { additions: number; deletions: number };
}

async function fetchRepoCommits(
	client: Client,
	fullName: string,
	window: ReadWindow,
	options: { stats?: boolean } = {},
): Promise<GitHubRead<DayCommit>> {
	const repo = shortName(fullName);
	const url = new URL(`${API_BASE}/repos/${fullName}/commits`);
	url.searchParams.set("author", client.username);
	url.searchParams.set("since", window.since);
	if (window.until) url.searchParams.set("until", window.until);

	const { items, capped } = await getPages<GitHubCommit>(client, url);
	const warnings: DayWarning[] = [];
	if (capped) {
		warnings.push({
			repo,
			message: `commit history stopped after ${client.maxPages} pages; the range may be incomplete`,
		});
	}

	const commits: DayCommit[] = items.map((item) => ({
		repo,
		sha: item.sha,
		message: item.commit.message,
		authorDate: item.commit.author.date,
		additions: item.stats?.additions ?? 0,
		deletions: item.stats?.deletions ?? 0,
		merge: (item.parents?.length ?? 0) > 1,
	}));

	// A backfill reads a range wide enough that one detail call per commit would
	// cost more than the GitHub allowance, so it asks for none and stores zeroes
	// rather than trading a missing day for a number.
	if (options.stats !== false) {
		await enrichCommitStats(client, fullName, commits);
	}

	return { items: commits, warnings, capped };
}

/**
 * The commit list has no stats, so each commit's detail is read for its line
 * counts. A failure keeps zeroes rather than losing the commit: the lines are
 * colour on the page, the commit is the work.
 */
async function enrichCommitStats(
	client: Client,
	fullName: string,
	commits: DayCommit[],
): Promise<void> {
	for (const batch of chunks(commits, STATS_CONCURRENCY)) {
		await Promise.all(
			batch.map(async (commit) => {
				try {
					const detail = await getJson<GitHubCommit>(
						client,
						`${API_BASE}/repos/${fullName}/commits/${commit.sha}`,
					);
					commit.additions = detail.stats?.additions ?? 0;
					commit.deletions = detail.stats?.deletions ?? 0;
				} catch {
					// Non-fatal: keep 0 for this commit.
				}
			}),
		);
	}
}

// =============================================================================
// Pull requests and issues
// =============================================================================

interface GitHubIssue {
	number: number;
	title: string;
	html_url: string;
	state: "open" | "closed";
	created_at: string;
	closed_at: string | null;
	updated_at: string;
	comments: number;
	user: { login: string };
	pull_request?: { html_url: string; merged_at: string | null };
}

interface GitHubIssueComment {
	id: number;
	created_at: string;
	issue_url: string;
	user: { login: string };
}

interface GitHubPullDetail {
	merge_commit_sha: string | null;
	additions?: number;
	deletions?: number;
	changed_files?: number;
}

async function fetchRepoThreads(
	client: Client,
	fullName: string,
	since: string,
): Promise<GitHubRead<ThreadRecord>> {
	const repo = shortName(fullName);
	const warnings: DayWarning[] = [];

	// A comment updates the issue's `updated_at`, so one list call covers every
	// thread with activity in the window: opened, closed, and commented on.
	const issuesUrl = new URL(`${API_BASE}/repos/${fullName}/issues`);
	issuesUrl.searchParams.set("state", "all");
	issuesUrl.searchParams.set("since", since);
	issuesUrl.searchParams.set("sort", "updated");
	issuesUrl.searchParams.set("direction", "asc");
	const listed = await getPages<GitHubIssue>(client, issuesUrl);
	if (listed.capped) {
		warnings.push({
			repo,
			message: `issue activity stopped after ${client.maxPages} pages; the range may be incomplete`,
		});
	}

	const commentsUrl = new URL(`${API_BASE}/repos/${fullName}/issues/comments`);
	commentsUrl.searchParams.set("since", since);
	commentsUrl.searchParams.set("sort", "updated");
	commentsUrl.searchParams.set("direction", "asc");
	const comments = await getPages<GitHubIssueComment>(client, commentsUrl);
	if (comments.capped) {
		warnings.push({
			repo,
			message: `comments stopped after ${client.maxPages} pages; the range may be incomplete`,
		});
	}

	// Her comments, by thread, with the timestamp the day is decided from.
	const herComments = new Map<number, string[]>();
	for (const comment of comments.items) {
		if (comment.user.login !== client.username) continue;
		const number = issueNumberFromUrl(comment.issue_url);
		if (number === null) continue;
		const dates = herComments.get(number);
		if (dates === undefined) herComments.set(number, [comment.created_at]);
		else dates.push(comment.created_at);
	}

	const records = listed.items.map((raw) => threadOf(repo, raw, herComments.get(raw.number) ?? []));

	// A merged pull request's detail is where `merge_commit_sha` and the diff
	// live; the list only says that it merged.
	for (const record of records) {
		if (record.mergedAt === null) continue;
		try {
			const detail = await getJson<GitHubPullDetail>(
				client,
				`${API_BASE}/repos/${fullName}/pulls/${record.number}`,
			);
			record.mergeCommit = detail.merge_commit_sha ?? null;
			record.additions = detail.additions ?? 0;
			record.deletions = detail.deletions ?? 0;
			record.changedFiles = detail.changed_files ?? 0;
		} catch (error) {
			warnings.push(warningFor(repo, `pull request #${record.number}`, error));
		}
	}

	return {
		items: records.filter((record) => belongsInWindow(record, client.username, since)),
		warnings,
		capped: listed.capped || comments.capped,
	};
}

function threadOf(repo: string, raw: GitHubIssue, herComments: string[]): ThreadRecord {
	return {
		repo,
		number: raw.number,
		pull: raw.pull_request !== undefined,
		author: raw.user.login,
		title: raw.title,
		url: raw.html_url,
		state: raw.state,
		createdAt: raw.created_at,
		closedAt: raw.closed_at,
		mergedAt: raw.pull_request?.merged_at ?? null,
		comments: raw.comments,
		herComments,
		additions: 0,
		deletions: 0,
		changedFiles: 0,
		mergeCommit: null,
	};
}

/**
 * Is there anything on this thread worth carrying to a caller?
 *
 * The list is filtered on `updated_at` which the *last* change sets, so a thread
 * can come back having been touched in the window by somebody else and by her
 * months ago. Keeping only threads she opened, closed or commented in narrows
 * it without deciding a date — that is the caller's job, and for the day's read
 * it is `activityOn`.
 *
 * The bound is deliberately loose: `since` is slack by two days already, and
 * the timestamps compared are the ones the date filter will use.
 */
function belongsInWindow(thread: ThreadRecord, username: string, since: string): boolean {
	const hers = thread.author === username;
	if (hers && thread.createdAt >= since) return true;
	if (hers && thread.closedAt !== null && thread.closedAt >= since) return true;
	return thread.herComments.length > 0;
}

function issueNumberFromUrl(url: string): number | null {
	const match = /\/(\d+)$/.exec(url);
	if (!match) return null;
	const number = Number(match[1]);
	return Number.isSafeInteger(number) ? number : null;
}

// =============================================================================
// Assembling
// =============================================================================

function uniqueCommits(commits: DayCommit[]): DayCommit[] {
	const byKey = new Map<string, DayCommit>();
	for (const commit of commits) {
		byKey.set(`${commit.repo}#${commit.sha}`, commit);
	}
	return [...byKey.values()];
}

function sortCommits(commits: DayCommit[]): DayCommit[] {
	return [...commits].sort(
		(left, right) =>
			compare(left.repo, right.repo) ||
			compare(left.authorDate, right.authorDate) ||
			compare(left.sha, right.sha),
	);
}

function sortByNumber<T extends { repo: string; number: number }>(items: T[]): T[] {
	return [...items].sort(
		(left, right) => compare(left.repo, right.repo) || left.number - right.number,
	);
}

// =============================================================================
// Dates
// =============================================================================

/** Does this ISO timestamp fall on `date` (YYYY-MM-DD) in `timezone`? */
export function localDateOf(iso: string, timezone: string): string {
	// "en-CA" formats as YYYY-MM-DD, which is the convention everywhere else here.
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date(iso));
}

function onDay(iso: string, options: { date: string; timezone: string }): boolean {
	return localDateOf(iso, options.timezone) === options.date;
}

function assertTimezone(timezone: string): void {
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
	} catch {
		throw new TypeError(`"${timezone.slice(0, 60)}" is not a timezone this runtime knows`);
	}
}

function isCalendarDay(date: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const parsed = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

// =============================================================================
// Small things
// =============================================================================

function shortName(fullName: string): string {
	const slash = fullName.indexOf("/");
	return slash === -1 ? fullName : fullName.slice(slash + 1);
}

function compare(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function chunks<T>(items: T[], size: number): T[][] {
	const result: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		result.push(items.slice(index, index + size));
	}
	return result;
}

function warningFor(repo: string, what: string, error: unknown): DayWarning {
	const reason = error instanceof Error ? error.message : String(error);
	return { repo, message: `could not read ${what}: ${reason}` };
}

function pause(ms: number): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => setTimeout(resolve, ms));
}
