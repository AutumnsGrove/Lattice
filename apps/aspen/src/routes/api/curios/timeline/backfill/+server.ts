/**
 * Timeline Curio API - Historical Backfill Endpoint
 *
 * POST /api/curios/timeline/backfill
 *
 * Fills in the heatmap's history. The nightly run writes one day at a time; this
 * writes a season, by reading each repo's commits, pull requests and issues once
 * and grouping them by the tenant's local date.
 *
 * Admin-only endpoint for initial setup and for re-reading history.
 *
 * ## What it is not
 *
 * It does not call a model, and it does not write a page: the backfill exists to
 * give `timeline_activity` the numbers the heatmap colours from, so a year of
 * work shows up without a year of nightlies and a year of model spend.
 *
 * ## One reader (#1928)
 *
 * This route used to carry its own GitHub fetcher — the third copy of the same
 * code, after #1798 retired the other two. It counted raw commits, dated them in
 * UTC, and never asked whether a commit was the one a merged pull request
 * already accounts for. It now reads through `createGitHubClient` from
 * `@autumnsgrove/curios/timeline/day`, which is what the nightly run reads
 * through, and totals the result with `tallyDays`, which uses the same
 * `activityOn` the day uses. So a backfilled day and a nightly day count the same
 * things:
 *
 * - a commit's date is its author date in the tenant's timezone, not UTC;
 * - a pull request's own merge, squash or rebase commit is folded into the pull
 *   request, so five commits and a merge is one merged pull request, not six
 *   commits;
 * - pull requests and issues opened, merged and closed are counted as themselves.
 *
 * ## Why it does not reuse `fetchTimelineDay`
 *
 * That function is per day and expensive by design: one commit-detail call per
 * commit for line counts, plus the issue and pull request calls of that one day.
 * Across a ninety-day range it multiplies GitHub calls by an order of magnitude.
 * So the range loop stays here and asks the same reader for a range without the
 * per-commit detail — which is why the line counts are zero unless
 * `withLineStats` asks for them. See that field below.
 */

import { assertTenantOwner } from "#lib/server/tenant-access.js";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
	getTimelineToken,
	TIMELINE_SECRET_KEYS,
} from "@autumnsgrove/curios/timeline/secrets.server";
import {
	createGitHubClient,
	tallyDays,
	threadSinceFor,
	type DayCommit,
	type ReadWindow,
	type ThreadRecord,
} from "@autumnsgrove/curios/timeline/day";
import { createThreshold } from "@autumnsgrove/lattice/platform/threshold/factory";
import { thresholdCheck } from "@autumnsgrove/lattice/platform/threshold/sveltekit";
import { API_ERRORS, throwGroveError, logGroveError } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

interface ConfigRow {
	github_username: string;
	github_token_encrypted: string;
	repos_include: string | null;
	repos_exclude: string | null;
	timezone: string | null;
}

interface BackfillRequest {
	startDate: string;
	endDate?: string;
	repoLimit?: number;
	/**
	 * Read each commit's detail for its line counts. Off by default because it
	 * costs one GitHub call per commit, which is more than the hourly allowance
	 * for a year of history. Worth turning on for a narrow range.
	 */
	withLineStats?: boolean;
}

/** Pages per list endpoint. A backfill reads once per repo, not once per day. */
const BACKFILL_MAX_PAGES = 30;

/** GitHub's own answer to an empty repository, which is not a failure. */
const EMPTY_REPOSITORY = 409;

export const POST: RequestHandler = async ({ request, platform, locals }) => {
	const db = cloudflareEnv.DB; // Core DB for SecretsManager (tenant_secrets, tenants)
	const curioDb = cloudflareEnv.CURIO_DB; // Curio DB for timeline_* tables
	const tenantId = await assertTenantOwner(platform, locals, "timeline-backfill");
	const user = locals.user;

	if (!db || !curioDb) {
		throwGroveError(500, API_ERRORS.DB_NOT_CONFIGURED, "API");
	}

	if (!user) {
		throwGroveError(401, API_ERRORS.UNAUTHORIZED, "API");
	}

	// Rate limit backfill (bulk GitHub API operation)
	const threshold = createThreshold(cloudflareEnv, {
		identifier: locals.user?.id,
	});
	if (threshold) {
		const denied = await thresholdCheck(threshold, {
			key: `ai/timeline-backfill:${user.id}`,
			limit: 5,
			windowSeconds: 86400, // 24 hours
			failMode: "closed",
		});
		if (denied) return denied;
	}

	const body = (await request.json()) as BackfillRequest;
	const {
		startDate, // YYYY-MM-DD - how far back to go
		endDate, // YYYY-MM-DD - defaults to today
		repoLimit = 10, // Max repos to process (rate limiting)
		withLineStats = false,
	} = body;
	const end = endDate ?? new Date().toISOString().split("T")[0];

	if (!isCalendarDay(startDate) || !isCalendarDay(end) || end < startDate) {
		throwGroveError(400, API_ERRORS.MISSING_REQUIRED_FIELDS, "API");
	}

	// Fetch config (timeline_curio_config lives in curio DB)
	const config = await curioDb
		.prepare(
			`SELECT
        github_username,
        github_token_encrypted,
        repos_include,
        repos_exclude,
        timezone
      FROM timeline_curio_config
      WHERE tenant_id = ?`,
		)
		.bind(tenantId)
		.first<ConfigRow>();

	if (!config) {
		throwGroveError(400, API_ERRORS.FEATURE_DISABLED, "API");
	}

	// Get token using SecretsManager
	const env = {
		DB: db,
		GROVE_KEK: cloudflareEnv.GROVE_KEK,
	};

	const githubResult = await getTimelineToken(env, tenantId, TIMELINE_SECRET_KEYS.GITHUB_TOKEN);

	const githubToken = githubResult.token;

	if (!githubToken) {
		logGroveError("API", API_ERRORS.UPSTREAM_ERROR, {
			detail: "GitHub token missing",
		});
		throwGroveError(500, API_ERRORS.UPSTREAM_ERROR, "API");
	}

	const includeRepos = config.repos_include ? JSON.parse(config.repos_include) : null;
	const excludeRepos = config.repos_exclude ? JSON.parse(config.repos_exclude) : null;

	// The day is a calendar day in the tenant's zone, exactly as the nightly run
	// reads it. A zone this runtime cannot format would date every commit wrongly,
	// so it is checked once and falls back to UTC out loud rather than silently.
	const warnings: string[] = [];
	const timezone = usableTimezone(config.timezone, warnings);

	const client = createGitHubClient({
		username: config.github_username,
		token: githubToken,
		userAgent: "Lattice-Timeline-Curio",
		maxPages: BACKFILL_MAX_PAGES,
	});

	try {
		// Step 1: her repos, in GitHub's pushed order, then the same include /
		// exclude policy the nightly run applies. Limiting is by most recently
		// pushed, which is what "the repos I actually work in" means.
		const discovered = await client.repos();
		warnings.push(...discovered.warnings.map(describe));

		let fullNames = discovered.items;
		if (includeRepos) {
			fullNames = fullNames.filter((fullName) => includeRepos.includes(shortName(fullName)));
		}
		if (excludeRepos) {
			fullNames = fullNames.filter((fullName) => !excludeRepos.includes(shortName(fullName)));
		}
		fullNames = fullNames.slice(0, Math.max(1, repoLimit));

		// Step 2: one read per repo for the whole range — commits as a window, and
		// every thread touched since the range began. A repo that cannot be read is
		// written down and the rest of the range survives; only discovery throws.
		const commits: DayCommit[] = [];
		const threads: ThreadRecord[] = [];
		const window: ReadWindow = {
			since: `${startDate}T00:00:00Z`,
			until: `${end}T23:59:59Z`,
		};
		const threadSince = threadSinceFor(startDate);

		let processedRepos = 0;
		let unreadableRepos = 0;

		for (const fullName of fullNames) {
			const repo = shortName(fullName);
			let read = 0;

			try {
				const found = await client.commits(fullName, window, { stats: withLineStats });
				warnings.push(...found.warnings.map(describe));
				commits.push(...found.items);
				read += found.items.length;
			} catch (error) {
				if (!isEmptyRepository(error)) {
					warnings.push(`could not read ${repo}'s commits: ${reasonOf(error)}`);
				}
			}

			try {
				const found = await client.threads(fullName, threadSince);
				warnings.push(...found.warnings.map(describe));
				threads.push(...found.items);
				read += found.items.length;
			} catch (error) {
				warnings.push(`could not read ${repo}'s pull requests and issues: ${reasonOf(error)}`);
			}

			if (read === 0) unreadableRepos++;
			processedRepos++;

			// Rate limit: 1 repo per second to stay clear of GitHub's secondary limits.
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}

		// Step 3: group by the tenant's local date and store. `MAX(...)` on the
		// conflict clause, as this route has always done, so a backfill can never
		// lower a night's real count.
		const days = tallyDays(commits, threads, {
			username: config.github_username,
			timezone,
			range: { start: startDate, end },
		});

		for (const day of days) {
			await curioDb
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
            commit_count = MAX(timeline_activity.commit_count, excluded.commit_count),
            repos_active = excluded.repos_active,
            lines_added = MAX(timeline_activity.lines_added, excluded.lines_added),
            lines_deleted = MAX(timeline_activity.lines_deleted, excluded.lines_deleted),
            pulls_opened = MAX(timeline_activity.pulls_opened, excluded.pulls_opened),
            pulls_merged = MAX(timeline_activity.pulls_merged, excluded.pulls_merged),
            issues_opened = MAX(timeline_activity.issues_opened, excluded.issues_opened),
            issues_closed = MAX(timeline_activity.issues_closed, excluded.issues_closed)`,
				)
				.bind(
					tenantId,
					day.date,
					day.commits,
					JSON.stringify(day.repos),
					day.additions,
					day.deletions,
					day.pullsOpened,
					day.pullsMerged,
					day.issuesOpened,
					day.issuesClosed,
				)
				.run();
		}

		const totals = days.reduce(
			(sum, day) => ({
				commits: sum.commits + day.commits,
				pullsOpened: sum.pullsOpened + day.pullsOpened,
				pullsMerged: sum.pullsMerged + day.pullsMerged,
				issuesOpened: sum.issuesOpened + day.issuesOpened,
				issuesClosed: sum.issuesClosed + day.issuesClosed,
			}),
			{ commits: 0, pullsOpened: 0, pullsMerged: 0, issuesOpened: 0, issuesClosed: 0 },
		);

		return json({
			success: true,
			message: `Backfilled ${totals.commits} commits, ${totals.pullsMerged} merged pull requests and ${totals.issuesClosed} closed issues across ${processedRepos} repos`,
			stats: {
				totalCommits: totals.commits,
				totalPullsOpened: totals.pullsOpened,
				totalPullsMerged: totals.pullsMerged,
				totalIssuesOpened: totals.issuesOpened,
				totalIssuesClosed: totals.issuesClosed,
				processedRepos,
				unreadableRepos,
				datesWithActivity: days.length,
				dateRange: { start: startDate, end },
				timezone,
				withLineStats,
				warnings,
			},
		});
	} catch (err) {
		logGroveError("API", API_ERRORS.OPERATION_FAILED, { cause: err });
		throwGroveError(500, API_ERRORS.OPERATION_FAILED, "API", { cause: err });
	}
};

// =============================================================================
// Small things
// =============================================================================

function isCalendarDay(date: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const parsed = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

function usableTimezone(configured: string | null, warnings: string[]): string {
	const zone = configured?.trim() || "UTC";
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: zone });
		return zone;
	} catch {
		warnings.push(
			`"${zone}" is not a timezone this runtime knows, so the backfill dated commits in UTC`,
		);
		return "UTC";
	}
}

function shortName(fullName: string): string {
	const slash = fullName.indexOf("/");
	return slash === -1 ? fullName : fullName.slice(slash + 1);
}

function describe(warning: { repo: string | null; message: string }): string {
	return warning.repo === null ? warning.message : `${warning.repo}: ${warning.message}`;
}

function isEmptyRepository(error: unknown): boolean {
	return typeof error === "object" && error !== null && "status" in error
		? (error as { status: unknown }).status === EMPTY_REPOSITORY
		: false;
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
