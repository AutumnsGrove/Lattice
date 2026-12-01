/**
 * The Guestbook panel, through the real worker.
 *
 * The panel's promise is the same as every curio's: the form submits, the action
 * fires, and what it wrote is there next time the page loads. Authorization is
 * `arbor-action-auth.test.ts`'s job and is proven once for all four panels.
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, page, request, signIn, tenantIdFor } from "./harness";
import { CURIO_ERRORS } from "@autumnsgrove/curios/errors";

const OWNER = "guestbook-panel@example.test";

interface Grove {
	tenant: string;
	tenantId: string;
}

async function grove(ownerEmail = OWNER): Promise<Grove> {
	const tenant = await createTenant({ ownerEmail });
	return { tenant, tenantId: await tenantIdFor(tenant) };
}

const ownerIn = () => signIn(undefined, { email: OWNER });

async function actionOf(response: Response) {
	const text = await response.text();
	try {
		return JSON.parse(text) as { type?: string; status?: number };
	} catch {
		return { type: undefined, status: response.status };
	}
}

async function save(g: Grove, fields: Record<string, string>) {
	const cookie = await ownerIn();
	return request("/arbor/curios/guestbook?/save", {
		tenant: g.tenant,
		cookie,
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
			`SELECT enabled, style, entries_per_page, require_approval, allow_emoji,
		        max_message_length, custom_prompt
		   FROM guestbook_config WHERE tenant_id = ?`,
		)
		.bind(tenantId)
		.first<{
			enabled: number;
			style: string;
			entries_per_page: number;
			require_approval: number;
			allow_emoji: number;
			max_message_length: number;
			custom_prompt: string | null;
		}>();
}

describe("the guestbook panel", () => {
	describe("happy", () => {
		it("saves the prompt, and the page reads it back", async () => {
			const g = await grove();

			const saved = await actionOf(await save(g, { customPrompt: "Leave a note, wanderer." }));
			expect(saved.type).toBe("success");

			expect((await stored(g.tenantId))?.custom_prompt).toBe("Leave a note, wanderer.");

			const reloaded = await page("/arbor/curios/guestbook", {
				tenant: g.tenant,
				cookie: await ownerIn(),
			});
			expect(reloaded.status).toBe(200);
			expect(reloaded.text).toContain("Leave a note, wanderer.");
		});

		it("turns the guestbook on and off with the box", async () => {
			const g = await grove();

			await save(g, { enabled: "true" });
			expect((await stored(g.tenantId))?.enabled).toBe(1);

			await save(g, { customPrompt: "off again" });
			expect((await stored(g.tenantId))?.enabled).toBe(0);
		});

		it("stores approval and emoji preferences as integers", async () => {
			const g = await grove();

			await save(g, { requireApproval: "true", allowEmoji: "true" });
			const on = await stored(g.tenantId);
			expect(on?.require_approval).toBe(1);
			expect(on?.allow_emoji).toBe(1);

			await save(g, {});
			const off = await stored(g.tenantId);
			expect(off?.require_approval).toBe(0);
			expect(off?.allow_emoji).toBe(0);
		});

		it("keeps the page size and message limit it was given", async () => {
			const g = await grove();

			await save(g, { entriesPerPage: "10", maxMessageLength: "280" });

			const row = await stored(g.tenantId);
			expect(row?.entries_per_page).toBe(10);
			expect(row?.max_message_length).toBe(280);
		});

		it("accepts a style and an inline mode from the offered sets", async () => {
			const g = await grove();

			await save(g, { style: "cozy", inlineMode: "styled" });

			expect((await stored(g.tenantId))?.style).toBe("cozy");
		});
	});

	describe("bad", () => {
		it("refuses a checkbox value it cannot read, instead of guessing", async () => {
			// The schema is all optional strings, so a form post has almost nothing
			// to get wrong — except a box whose value is neither checked nor
			// unchecked. Before `zCheckbox` this read as false and said nothing.
			const g = await grove();

			const result = await actionOf(await save(g, { enabled: "yes" }));

			expect(result.type).toBe("failure");
			expect(result.status).toBe(400);
			expect(await stored(g.tenantId)).toBeNull();
		});

		it("names the shared validation code when it refuses", async () => {
			const g = await grove();

			const response = await save(g, { enabled: "yes" });

			expect(await response.text()).toContain(CURIO_ERRORS.INVALID_FORM.code);
		});

		it("falls back to the default style rather than refusing an unknown one", async () => {
			// Deliberate, not a gap: an unknown style is corrected, the rest of the
			// form is still saved. Worth pinning so a future change to strict
			// validation is a decision rather than an accident.
			const g = await grove();

			const saved = await actionOf(await save(g, { style: "garish", customPrompt: "Still saved" }));

			expect(saved.type).toBe("success");
			expect((await stored(g.tenantId))?.style).toBe("cozy");
			expect((await stored(g.tenantId))?.custom_prompt).toBe("Still saved");
		});
	});

	describe("sad", () => {
		it("does not move another grove's guestbook", async () => {
			const mine = await grove();
			await save(mine, { customPrompt: "Mine" });
			expect((await stored(mine.tenantId))?.custom_prompt).toBe("Mine");

			const theirs = await grove("guestbook-neighbour@example.test");
			expect(await stored(theirs.tenantId)).toBeNull();
		});

		it("renders for an owner who has never saved anything", async () => {
			const g = await grove();

			const fresh = await page("/arbor/curios/guestbook", {
				tenant: g.tenant,
				cookie: await ownerIn(),
			});

			expect(fresh.status).toBe(200);
		});
	});
});
