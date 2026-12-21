/**
 * The Timeline panel, through the real worker.
 *
 * The panel saves configuration; the expensive half — generating and backfilling
 * days — lives behind `/api/curios/timeline/*` and calls a model. That half is
 * slice 5's job and is tested for its gates only, deliberately: a test that runs
 * a model is slow, costs money and fails for reasons no one here can fix.
 *
 * Authorization is `arbor-action-auth.test.ts`'s job, proven once for all four.
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, json, page, request, signIn, tenantIdFor } from "./harness";
import { CURIO_ERRORS } from "@autumnsgrove/curios/errors";

const OWNER = "timeline-panel@example.test";

interface Grove {
	tenant: string;
	tenantId: string;
	owner: string;
}

async function grove(ownerEmail = OWNER): Promise<Grove> {
	const tenant = await createTenant({ ownerEmail });
	return { tenant, tenantId: await tenantIdFor(tenant), owner: ownerEmail };
}

interface ActionResult {
	type?: string;
	status?: number;
	raw: string;
}

async function save(g: Grove, fields: Record<string, string>): Promise<ActionResult> {
	const cookie = await signIn(undefined, { email: g.owner });
	const response = await request("/arbor/curios/timeline?/save", {
		tenant: g.tenant,
		cookie,
		method: "POST",
		headers: {
			origin: `https://${g.tenant}.grove.place`,
			"content-type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams(fields).toString(),
	});
	const raw = await response.text();
	try {
		const parsed = JSON.parse(raw) as { type?: string; status?: number };
		return { type: parsed.type, status: parsed.status, raw };
	} catch {
		return { type: undefined, status: response.status, raw };
	}
}

async function stored(tenantId: string) {
	return env
		.CURIO_DB!.prepare(
			`SELECT enabled, github_username, owner_name, timezone, openrouter_model, voice_preset
		   FROM timeline_curio_config WHERE tenant_id = ?`,
		)
		.bind(tenantId)
		.first<{
			enabled: number;
			github_username: string | null;
			owner_name: string | null;
			timezone: string | null;
			openrouter_model: string | null;
			voice_preset: string | null;
		}>();
}

describe("the timeline panel", () => {
	describe("happy", () => {
		it("saves a setting, and the page reads it back", async () => {
			const g = await grove();

			const saved = await save(g, { ownerName: "Autumn", timezone: "Europe/London" });
			expect(saved.type).toBe("success");

			const row = await stored(g.tenantId);
			expect(row?.owner_name).toBe("Autumn");
			expect(row?.timezone).toBe("Europe/London");

			const reloaded = await page("/arbor/curios/timeline", {
				tenant: g.tenant,
				cookie: await signIn(undefined, { email: g.owner }),
			});
			expect(reloaded.status).toBe(200);
		});

		it("turns the timeline on when it has what it needs", async () => {
			const g = await grove();

			const saved = await save(g, { enabled: "true", githubUsername: "autumnsgrove" });

			expect(saved.type).toBe("success");
			expect((await stored(g.tenantId))?.enabled).toBe(1);
			expect((await stored(g.tenantId))?.github_username).toBe("autumnsgrove");
		});

		it("turns it off again from an absent box", async () => {
			const g = await grove();
			await save(g, { enabled: "true", githubUsername: "autumnsgrove" });

			await save(g, { githubUsername: "autumnsgrove" });

			expect((await stored(g.tenantId))?.enabled).toBe(0);
		});

		it("keeps a model and a voice it was given", async () => {
			const g = await grove();

			const saved = await save(g, {
				openrouterModel: "deepseek/deepseek-v4.1-flash-1214",
				voicePreset: "poetic",
			});

			expect(saved.type).toBe("success");
			expect((await stored(g.tenantId))?.voice_preset).toBe("poetic");
			expect((await stored(g.tenantId))?.openrouter_model).toBe(
				"deepseek/deepseek-v4.1-flash-1214",
			);
		});

		it("saves a retired model as the one that replaced it", async () => {
			const g = await grove();

			const saved = await save(g, {
				openrouterModel: "deepseek/deepseek-v4.1-flash-1017",
				voicePreset: "poetic",
			});

			expect(saved.type).toBe("success");
			expect((await stored(g.tenantId))?.openrouter_model).toBe(
				"deepseek/deepseek-v4.1-flash-1214",
			);
		});
	});

	describe("the heatmap's days", () => {
		/** Turn the timeline on and give it a day's activity, the way a backfill would. */
		async function seed(g: Grove) {
			await save(g, {
				enabled: "true",
				githubUsername: "autumnsgrove",
				timezone: "America/Los_Angeles",
			});
			await env
				.CURIO_DB!.prepare(
					`INSERT INTO timeline_activity (
						tenant_id, activity_date, commit_count, repos_active,
						lines_added, lines_deleted,
						pulls_opened, pulls_merged, issues_opened, issues_closed
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(g.tenantId, "2026-11-21", 4, '["Lattice"]', 120, 30, 2, 1, 1, 3)
				.run();
			// The heatmap sits above the day's cards, so the page needs one day to
			// have a page. Its prose is not what this is testing.
			await env
				.CURIO_DB!.prepare(
					`INSERT INTO timeline_summaries (
						id, tenant_id, summary_date, brief_summary, detailed_timeline,
						commit_count, repos_active, total_additions, total_deletions
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					`${g.tenantId}-2026-11-21`,
					g.tenantId,
					"2026-11-21",
					"A day with one pull request in it.",
					"### Lattice\n\n- the line",
					4,
					'["Lattice"]',
					120,
					30,
				)
				.run();
		}

		it("reads the pull requests and issues a day was made of", async () => {
			const g = await grove();
			await seed(g);

			const { status, body } = await json<{
				activity: Array<Record<string, number | string>>;
				stats: Record<string, number>;
			}>("/api/curios/timeline/activity", { tenant: g.tenant });

			expect(status).toBe(200);
			// The migration applied on a real D1, and the row reads back whole.
			expect(body.activity[0]).toMatchObject({
				date: "2026-11-21",
				commits: 4,
				pullsOpened: 2,
				pullsMerged: 1,
				issuesOpened: 1,
				issuesClosed: 3,
			});
			expect(body.stats.totalPullsMerged).toBe(1);
			expect(body.stats.totalIssuesClosed).toBe(3);
		});

		it("shows the heatmap with the day's threads in its totals", async () => {
			const g = await grove();
			await seed(g);

			const loaded = await page("/timeline", { tenant: g.tenant });

			expect(loaded.status).toBe(200);
			// Rendered from the day, not from an empty grid: a heatmap that only
			// counted commits would show four and nothing else.
			expect(loaded.html).toContain("pull requests merged");
			expect(loaded.html).toContain("issues closed");
		});
	});

	describe("bad", () => {
		it("refuses to enable without a GitHub username, and says why", async () => {
			// The one failure a Wanderer actually hits: turning the timeline on
			// before telling it whose days to read.
			const g = await grove();

			const saved = await save(g, { enabled: "true" });

			expect(saved.type).toBe("failure");
			expect(saved.status).toBe(400);
			expect(saved.raw).toContain(CURIO_ERRORS.TIMELINE_GITHUB_USERNAME_REQUIRED.code);
			expect(await stored(g.tenantId)).toBeNull();
		});

		it("refuses a checkbox value it cannot read", async () => {
			const g = await grove();

			const saved = await save(g, { enabled: "yes", githubUsername: "autumnsgrove" });

			expect(saved.type).toBe("failure");
			expect(saved.raw).toContain(CURIO_ERRORS.INVALID_FORM.code);
		});
	});

	describe("sad", () => {
		it("does not move another grove's timeline", async () => {
			const mine = await grove();
			await save(mine, { ownerName: "Mine" });
			expect((await stored(mine.tenantId))?.owner_name).toBe("Mine");

			const theirs = await grove("timeline-neighbour@example.test");
			expect(await stored(theirs.tenantId)).toBeNull();
		});

		it("renders for an owner who has never configured it", async () => {
			const g = await grove();

			const fresh = await page("/arbor/curios/timeline", {
				tenant: g.tenant,
				cookie: await signIn(undefined, { email: g.owner }),
			});

			expect(fresh.status).toBe(200);
		});
	});
});
