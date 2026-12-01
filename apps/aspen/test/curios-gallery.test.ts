/**
 * The Gallery panel, through the real worker.
 *
 * What is checked here is the panel's own promise: the form submits, the action
 * fires, and what it wrote is there next time the page loads. Who is allowed to
 * submit is `arbor-action-auth.test.ts`'s job — that guard is applied to all four
 * curio panels identically and is proven once, not four times.
 *
 * The assertions read the row and the rendered page rather than the response
 * shape: an action that answers 200 and forgets the setting is the failure worth
 * catching, and an un-enhanced POST answers 200 whatever the action decided.
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, page, request, signIn, tenantIdFor } from "./harness";
import { CURIO_ERRORS } from "@autumnsgrove/curios/errors";

const OWNER = "gallery-panel@example.test";

interface Grove {
	tenant: string;
	tenantId: string;
}

/**
 * A grove, and nobody signed in.
 *
 * The cookie is taken per request rather than stored on the grove: signing in
 * twice in one test leaves whichever session came second, so a helper that
 * signed in eagerly would quietly use the wrong one.
 */
async function grove(ownerEmail = OWNER): Promise<Grove> {
	const tenant = await createTenant({ ownerEmail });
	return { tenant, tenantId: await tenantIdFor(tenant) };
}

const ownerIn = () => signIn(undefined, { email: OWNER });

/** The action envelope an un-enhanced POST comes back as. */
async function actionOf(response: Response) {
	const text = await response.text();
	try {
		return JSON.parse(text) as { type?: string; status?: number };
	} catch {
		return { type: undefined, status: response.status };
	}
}

async function save(g: Grove, fields: Record<string, string>, cookie?: string) {
	return request("/arbor/curios/gallery?/save", {
		tenant: g.tenant,
		cookie: cookie ?? (await ownerIn()),
		method: "POST",
		headers: {
			origin: `https://${g.tenant}.grove.place`,
			"content-type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams(fields).toString(),
	});
}

async function stored(tenantId: string) {
	return env
		.CURIO_DB!.prepare(
			`SELECT enabled, gallery_title, items_per_page, grid_style, show_dates
		   FROM gallery_curio_config WHERE tenant_id = ?`,
		)
		.bind(tenantId)
		.first<{
			enabled: number;
			gallery_title: string | null;
			items_per_page: number;
			grid_style: string | null;
			show_dates: number;
		}>();
}

describe("the gallery panel", () => {
	describe("happy", () => {
		it("saves a setting, and the page reads it back", async () => {
			const g = await grove();

			const saved = await actionOf(await save(g, { galleryTitle: "Photographs" }));
			expect(saved.type).toBe("success");

			expect((await stored(g.tenantId))?.gallery_title).toBe("Photographs");

			const reloaded = await page("/arbor/curios/gallery", {
				tenant: g.tenant,
				cookie: await ownerIn(),
			});
			expect(reloaded.status).toBe(200);
			expect(reloaded.text).toContain("Photographs");
		});

		it("turns the gallery on from a ticked box and off from an absent one", async () => {
			const g = await grove();

			await save(g, { enabled: "true" });
			expect((await stored(g.tenantId))?.enabled).toBe(1);

			// An unticked checkbox posts nothing at all, which is the case the
			// schema default and the checkbox helper have to agree on.
			await save(g, { galleryTitle: "Still here" });
			expect((await stored(g.tenantId))?.enabled).toBe(0);
		});

		it("stores the other boxes as integers", async () => {
			const g = await grove();

			await save(g, { showDates: "true" });
			expect((await stored(g.tenantId))?.show_dates).toBe(1);

			await save(g, {});
			expect((await stored(g.tenantId))?.show_dates).toBe(0);
		});

		it("keeps a page size inside the allowed range", async () => {
			const g = await grove();

			await save(g, { itemsPerPage: "60" });
			expect((await stored(g.tenantId))?.items_per_page).toBe(60);
		});
	});

	describe("bad", () => {
		it("refuses a page size below the floor and names the code", async () => {
			const g = await grove();

			const result = await actionOf(await save(g, { itemsPerPage: "5" }));

			expect(result.type).toBe("failure");
			expect(result.status).toBe(400);
			expect(await stored(g.tenantId)).toBeNull();
		});

		it("refuses a page size that is not a number", async () => {
			const g = await grove();

			const result = await actionOf(await save(g, { itemsPerPage: "many" }));

			expect(result.type).toBe("failure");
			expect(await stored(g.tenantId)).toBeNull();
		});

		it("reports the gallery error code, not a failed write", async () => {
			// The invalid payload used to be reported as ARBOR_ERRORS.SAVE_FAILED,
			// which told a log reader the write failed when it never started.
			const g = await grove();

			const response = await save(g, { itemsPerPage: "5" });
			expect(await response.text()).toContain(CURIO_ERRORS.GALLERY_CONFIG_INVALID.code);
		});
	});

	describe("sad", () => {
		it("does not move another grove's gallery", async () => {
			const mine = await grove();
			await save(mine, { galleryTitle: "Mine", enabled: "true" });
			expect((await stored(mine.tenantId))?.gallery_title).toBe("Mine");

			// A neighbour that exists and was never saved to.
			const theirs = await grove("gallery-neighbour@example.test");
			expect(await stored(theirs.tenantId)).toBeNull();
		});

		it("renders for an owner who has never saved anything", async () => {
			const g = await grove();

			const fresh = await page("/arbor/curios/gallery", {
				tenant: g.tenant,
				cookie: await ownerIn(),
			});

			expect(fresh.status).toBe(200);
		});
	});
});
