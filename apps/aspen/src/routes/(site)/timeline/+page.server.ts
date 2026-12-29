/**
 * Timeline Public Route - Server
 *
 * Loads timeline summaries and activity data for the public timeline page.
 * Requires Timeline Curio to be enabled for the current tenant.
 */

import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { SITE_ERRORS, throwGroveError, logGroveError } from "@autumnsgrove/lattice/errors";
import { env as cloudflareEnv } from "cloudflare:workers";

interface SummaryRow {
	id: string;
	summary_date: string;
	brief_summary: string | null;
	detailed_timeline: string | null;
	gutter_content: string | null;
	commit_count: number;
	repos_active: string | null;
	total_additions: number;
	total_deletions: number;
}

interface ActivityRow {
	activity_date: string;
	commit_count: number;
	pulls_opened: number;
	pulls_merged: number;
	issues_opened: number;
	issues_closed: number;
}

interface ConfigRow {
	enabled: number;
	github_username: string;
	owner_name: string | null;
}

export const load: PageServerLoad = async ({ url, platform, locals }) => {
	const db = cloudflareEnv.CURIO_DB;
	const tenantId = locals.tenantId;

	if (!db) {
		throwGroveError(503, SITE_ERRORS.DB_NOT_CONFIGURED, "Site");
	}

	if (!tenantId) {
		throwGroveError(400, SITE_ERRORS.TENANT_CONTEXT_REQUIRED, "Site");
	}

	// Check if timeline is enabled for this tenant
	const config = await db
		.prepare(
			`SELECT enabled, github_username, owner_name
       FROM timeline_curio_config
       WHERE tenant_id = ?`,
		)
		.bind(tenantId)
		.first<ConfigRow>();

	if (!config?.enabled) {
		throwGroveError(404, SITE_ERRORS.FEATURE_NOT_ENABLED, "Site");
	}

	// Pagination params
	const limit = Math.min(parseInt(url.searchParams.get("limit") ?? "30"), 100);
	const offset = parseInt(url.searchParams.get("offset") ?? "0");

	// Run all three queries in parallel (300-600ms savings vs sequential)
	// Wrap in try-catch to provide graceful error handling
	let summariesResult: { success: boolean; results?: SummaryRow[] };
	let countResult: { total: number } | null;
	let activityResult: { success: boolean; results?: ActivityRow[] };

	try {
		[summariesResult, countResult, activityResult] = await Promise.all([
			// Fetch summaries
			db
				.prepare(
					`SELECT
            id,
            summary_date,
            brief_summary,
            detailed_timeline,
            gutter_content,
            commit_count,
            repos_active,
            total_additions,
            total_deletions
          FROM timeline_summaries
          WHERE tenant_id = ? AND summary_date IS NOT NULL
          ORDER BY summary_date DESC
          LIMIT ? OFFSET ?`,
				)
				.bind(tenantId, limit, offset)
				.all<SummaryRow>(),

			// Get total count
			db
				.prepare(
					`SELECT COUNT(*) as total FROM timeline_summaries WHERE tenant_id = ? AND summary_date IS NOT NULL`,
				)
				.bind(tenantId)
				.first<{ total: number }>(),

			// Fetch activity data for heatmap (last 365 days). The thread counts are
			// what makes a tooltip a day rather than a commit list (#1928).
			db
				.prepare(
					`SELECT activity_date, commit_count,
                pulls_opened, pulls_merged, issues_opened, issues_closed
           FROM timeline_activity
           WHERE tenant_id = ?
             AND activity_date >= date('now', '-365 days')
           ORDER BY activity_date ASC`,
				)
				.bind(tenantId)
				.all<ActivityRow>(),
		]);
	} catch (err) {
		throwGroveError(500, SITE_ERRORS.PAGE_LOAD_FAILED, "Site", { cause: err });
	}

	const total = countResult?.total ?? 0;

	// Transform summaries
	const summaries = (summariesResult.results ?? []).map((row) => ({
		id: row.id,
		summary_date: row.summary_date,
		brief_summary: row.brief_summary,
		detailed_timeline: row.detailed_timeline,
		gutter_content: row.gutter_content ? JSON.parse(row.gutter_content) : null,
		commit_count: row.commit_count,
		repos_active: row.repos_active ? JSON.parse(row.repos_active) : [],
		total_additions: row.total_additions,
		total_deletions: row.total_deletions,
	}));

	const activity = (activityResult.results ?? []).map((row) => ({
		date: row.activity_date,
		commits: row.commit_count,
		pullsOpened: row.pulls_opened,
		pullsMerged: row.pulls_merged,
		issuesOpened: row.issues_opened,
		issuesClosed: row.issues_closed,
	}));

	return {
		summaries,
		activity,
		pagination: {
			limit,
			offset,
			total,
			hasMore: offset + summaries.length < total,
		},
		config: {
			githubUsername: config.github_username,
			ownerName: config.owner_name,
		},
	};
};
