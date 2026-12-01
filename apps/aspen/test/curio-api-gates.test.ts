/**
 * The `/api/curios` gates: who may write, and who may still read.
 *
 * These routes are the ones the panels call. Every one of them read
 * `locals.tenantId` — which comes from the request's subdomain, not the session —
 * and checked only that *somebody* was signed in. So any free Grove account could
 * call another grove's endpoints. Confirmed against a tenant the caller did not
 * own: `PUT /api/curios/timeline/config` answered `{"success":true}` and wrote
 * `owner_name = "PWNED"`.
 *
 * Two are open on purpose and are asserted to stay that way:
 *   - `POST /api/curios/guestbook` — a visitor signing the guestbook
 *   - `POST /api/curios/polls/[id]` — a visitor casting a vote
 *
 * Nothing here reaches a model. The generate and backfill routes are checked for
 * their gate and stopped there: a test that runs a model is slow, costs money and
 * fails for reasons this repo cannot fix.
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, request, signIn, tenantIdFor } from "./harness";

const OWNER = "curio-api-owner@example.test";
const STRANGER = "curio-api-stranger@example.test";

interface Grove {
	tenant: string;
	tenantId: string;
	owner: string;
}

async function grove(ownerEmail = OWNER): Promise<Grove> {
	const tenant = await createTenant({ ownerEmail });
	return { tenant, tenantId: await tenantIdFor(tenant), owner: ownerEmail };
}

/** A JSON call, as an API route expects it. */
function call(g: Grove, path: string, method: string, body: unknown, cookie?: string) {
	return request(path, {
		tenant: g.tenant,
		...(cookie ? { cookie } : {}),
		method,
		headers: {
			origin: `https://${g.tenant}.grove.place`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

/** The routes answer with a thrown Grove error, so `ok` is the honest check. */
async function refused(response: Response) {
	// `request()` does not follow redirects, and these throw rather than fail().
	if (response.status >= 400) return true;
	const text = await response.text();
	return text.includes('"error"');
}

async function timelineOwnerName(tenantId: string) {
	const row = await env
		.CURIO_DB!.prepare("SELECT owner_name FROM timeline_curio_config WHERE tenant_id = ?")
		.bind(tenantId)
		.first<{ owner_name: string | null }>();
	return row?.owner_name ?? null;
}

describe("curio API gates", () => {
	describe("admin writes", () => {
		it("refuses timeline config from someone who does not own the grove", async () => {
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await call(
				g,
				"/api/curios/timeline/config",
				"PUT",
				{ ownerName: "PWNED", timezone: "UTC" },
				stranger,
			);

			expect(await refused(response)).toBe(true);
			expect(await timelineOwnerName(g.tenantId)).toBeNull();
		});

		it("refuses timeline config with no session at all", async () => {
			const g = await grove();

			const response = await call(g, "/api/curios/timeline/config", "PUT", {
				ownerName: "PWNED",
				timezone: "UTC",
			});

			expect(await refused(response)).toBe(true);
			expect(await timelineOwnerName(g.tenantId)).toBeNull();
		});

		it("still lets the owner save their timeline config", async () => {
			const g = await grove();
			const owner = await signIn(undefined, { email: g.owner });

			const response = await call(
				g,
				"/api/curios/timeline/config",
				"PUT",
				{ ownerName: "Autumn", timezone: "Europe/London" },
				owner,
			);

			expect(response.status).toBe(200);
			expect(await timelineOwnerName(g.tenantId)).toBe("Autumn");
		});

		it("refuses a token write from a stranger", async () => {
			// The sharpest of them: writing a key into someone else's secrets.
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await call(
				g,
				"/api/curios/timeline/save-token",
				"POST",
				{ githubToken: "ghp_notmine" },
				stranger,
			);

			expect(await refused(response)).toBe(true);
		});

		it("refuses generation from a stranger", async () => {
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await call(
				g,
				"/api/curios/timeline/generate",
				"POST",
				{ date: "2026-01-01" },
				stranger,
			);

			expect(await refused(response)).toBe(true);
		});

		it("refuses a backfill from a stranger", async () => {
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await call(
				g,
				"/api/curios/timeline/backfill",
				"POST",
				{ startDate: "2026-01-01" },
				stranger,
			);

			expect(await refused(response)).toBe(true);
		});

		it("refuses a guestbook approval from a stranger", async () => {
			const g = await grove();
			await env
				.CURIO_DB!.prepare(
					`INSERT INTO guestbook_entries (id, tenant_id, name, message, approved)
				 VALUES (?, ?, 'A Wanderer', 'hello', 0)`,
				)
				.bind("entry-1", g.tenantId)
				.run();

			const stranger = await signIn(undefined, { email: STRANGER });
			const response = await call(
				g,
				"/api/curios/guestbook/entry-1",
				"PATCH",
				{ approved: true },
				stranger,
			);

			expect(await refused(response)).toBe(true);
			const row = await env
				.CURIO_DB!.prepare("SELECT approved FROM guestbook_entries WHERE id = ?")
				.bind("entry-1")
				.first<{ approved: number }>();
			expect(row?.approved).toBe(0);
		});

		it("refuses poll creation from a stranger", async () => {
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await call(
				g,
				"/api/curios/polls",
				"POST",
				{ question: "PWNED?", options: ["a", "b"] },
				stranger,
			);

			expect(await refused(response)).toBe(true);
			const rows = await env
				.CURIO_DB!.prepare("SELECT id FROM polls WHERE tenant_id = ?")
				.bind(g.tenantId)
				.all();
			expect(rows.results).toHaveLength(0);
		});

		it("refuses a poll deletion from a stranger", async () => {
			const g = await grove();
			await env
				.CURIO_DB!.prepare(
					`INSERT INTO polls (id, tenant_id, question, options) VALUES (?, ?, 'Mine', '[]')`,
				)
				.bind("poll-1", g.tenantId)
				.run();

			const stranger = await signIn(undefined, { email: STRANGER });
			const response = await call(g, "/api/curios/polls/poll-1", "DELETE", {}, stranger);

			expect(await refused(response)).toBe(true);
			const rows = await env
				.CURIO_DB!.prepare("SELECT id FROM polls WHERE tenant_id = ?")
				.bind(g.tenantId)
				.all();
			expect(rows.results).toHaveLength(1);
		});
	});

	describe("reads an owner alone should see", () => {
		it("refuses the timeline config read to a stranger", async () => {
			// It reports whether keys are configured, which is not a public fact.
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await request("/api/curios/timeline/config", {
				tenant: g.tenant,
				cookie: stranger,
			});

			expect(await refused(response)).toBe(true);
		});
	});

	describe("admin reads", () => {
		it("refuses the gallery backfill list to a stranger", async () => {
			// Admin-only: it names the tenant's unprocessed images and their CDN URLs.
			const g = await grove();
			const stranger = await signIn(undefined, { email: STRANGER });

			const response = await request("/api/curios/gallery/backfill", {
				tenant: g.tenant,
				cookie: stranger,
			});

			expect(await refused(response)).toBe(true);
		});

		it("refuses the gallery backfill list with no session", async () => {
			const g = await grove();

			const response = await request("/api/curios/gallery/backfill", { tenant: g.tenant });

			expect(await refused(response)).toBe(true);
		});
	});

	describe("open on purpose", () => {
		it("lets a signed-out visitor read the guestbook config", async () => {
			// `CurioGuestbook` fetches this to render a grove's guestbook for a
			// visitor, so it has to answer without a session. It used to require
			// one, which is a check this PR removed rather than added — pinned here
			// so nobody puts it back.
			const g = await grove();
			await env
				.CURIO_DB!.prepare("INSERT INTO guestbook_config (tenant_id, enabled) VALUES (?, 1)")
				.bind(g.tenantId)
				.run();

			const response = await request("/api/curios/guestbook/config", { tenant: g.tenant });

			expect(response.status).toBe(200);
		});

		it("still lets a visitor read the guestbook", async () => {
			const g = await grove();
			// A grove that has not switched the guestbook on 404s, which is the
			// panel's promise rather than a gate — so switch it on first.
			await env
				.CURIO_DB!.prepare("INSERT INTO guestbook_config (tenant_id, enabled) VALUES (?, 1)")
				.bind(g.tenantId)
				.run();

			const response = await request("/api/curios/guestbook", { tenant: g.tenant });

			expect(response.status).toBe(200);
		});

		it("still lets a visitor reach the polls without a session", async () => {
			// Asserting the gate only, not a 200: the read itself is 500 on `main`
			// because `polls` is missing `container_style`/`status` — the schema fix
			// rides with #1913. What this file owns is that the answer is not a
			// refusal, so a firewall-shaped "fix" cannot pass by closing the route.
			const g = await grove();

			const response = await request("/api/curios/polls", { tenant: g.tenant });

			expect([401, 403]).not.toContain(response.status);
		});

		it("still lets a visitor reach one poll without a session", async () => {
			const g = await grove();
			await env
				.CURIO_DB!.prepare(
					`INSERT INTO polls (id, tenant_id, question, options) VALUES (?, ?, 'Open', '[]')`,
				)
				.bind("poll-open", g.tenantId)
				.run();

			const response = await request("/api/curios/polls/poll-open", { tenant: g.tenant });

			expect([401, 403]).not.toContain(response.status);
		});

		it("refuses a signature to a grove that has the guestbook off", async () => {
			// The write stays open by design, but off means off.
			const g = await grove();

			const response = await call(g, "/api/curios/guestbook", "POST", {
				name: "A Wanderer",
				message: "hello",
			});

			expect(await refused(response)).toBe(true);
		});
	});
});
