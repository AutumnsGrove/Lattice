/**
 * The Polls panel, through the real worker.
 *
 * The only panel with more than one action: `create`, `archive`, `duplicate` and
 * `remove`. Each one is exercised here, because they share a `form` and the page
 * reads its toast off that — the per-action flags that used to distinguish them
 * are gone, and the action now returns the sentence instead.
 *
 * Authorization is `arbor-action-auth.test.ts`'s job, proven once for all four.
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, page, request, signIn, tenantIdFor } from "./harness";
import { CURIO_ERRORS } from "@autumnsgrove/curios/errors";

const OWNER = "polls-panel@example.test";

interface Grove {
	tenant: string;
	tenantId: string;
	/** Who owns it — the actions sign in as the grove's own owner. */
	owner: string;
}

async function grove(ownerEmail = OWNER): Promise<Grove> {
	const tenant = await createTenant({ ownerEmail });
	return { tenant, tenantId: await tenantIdFor(tenant), owner: ownerEmail };
}

/**
 * The result envelope, plus the raw body.
 *
 * SvelteKit serializes the action's return value with devalue, so `message` is
 * not a field you can read back — the sentence is in the body, which is what a
 * test can honestly check and what the page will toast.
 */
interface ActionResult {
	type?: string;
	status?: number;
	raw: string;
}

async function act(
	g: Grove,
	action: string,
	fields: Record<string, string>,
): Promise<ActionResult> {
	const cookie = await signIn(undefined, { email: g.owner });
	const response = await request(`/arbor/curios/polls?/${action}`, {
		tenant: g.tenant,
		cookie,
		method: "POST",
		headers: {
			origin: `https://${g.tenant}.grove.place`,
			"content-type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams(fields).toString(),
	});
	return envelope(response);
}

/** An un-enhanced POST answers 200 with the action's result inside. */
async function envelope(response: Response): Promise<ActionResult> {
	const raw = await response.text();
	try {
		const parsed = JSON.parse(raw) as { type?: string; status?: number };
		return { type: parsed.type, status: parsed.status, raw };
	} catch {
		return { type: undefined, status: response.status, raw };
	}
}

async function create(g: Grove, question = "Which tea?", options = ["black", "green"]) {
	const body = await act(g, "create", {
		question,
		option_0: options[0],
		option_1: options[1],
	});
	return body;
}

async function rows(tenantId: string) {
	const result = await env
		.CURIO_DB!.prepare(
			"SELECT id, question, status, is_pinned, options FROM polls WHERE tenant_id = ? ORDER BY created_at",
		)
		.bind(tenantId)
		.all<{ id: string; question: string; status: string; is_pinned: number; options: string }>();
	return result.results ?? [];
}

describe("the polls panel", () => {
	describe("happy", () => {
		it("creates a poll with its options and says so", async () => {
			const g = await grove();

			const result = await create(g);

			expect(result.type).toBe("success");
			expect(result.raw).toContain("Poll created!");

			const stored = await rows(g.tenantId);
			expect(stored).toHaveLength(1);
			expect(stored[0].question).toBe("Which tea?");
			expect(JSON.parse(stored[0].options)).toHaveLength(2);
		});

		it("pins a poll from a ticked box and not from an absent one", async () => {
			const g = await grove();

			await act(g, "create", {
				question: "Pinned?",
				option_0: "a",
				option_1: "b",
				isPinned: "true",
			});
			await act(g, "create", { question: "Loose?", option_0: "a", option_1: "b" });

			const stored = await rows(g.tenantId);
			expect(stored.map((row) => row.is_pinned)).toEqual([1, 0]);
		});

		it("archives a poll and says so", async () => {
			const g = await grove();
			await create(g);
			const [poll] = await rows(g.tenantId);

			const result = await act(g, "archive", { pollId: poll.id });

			expect(result.type).toBe("success");
			expect(result.raw).toContain("Poll archived.");
			expect((await rows(g.tenantId))[0].status).toBe("archived");
		});

		it("duplicates a poll as a fresh one", async () => {
			const g = await grove();
			await create(g);
			const [poll] = await rows(g.tenantId);

			const result = await act(g, "duplicate", { pollId: poll.id });

			expect(result.type).toBe("success");
			expect(result.raw).toContain("Poll duplicated!");
			expect(await rows(g.tenantId)).toHaveLength(2);
		});

		it("removes a poll and says so", async () => {
			const g = await grove();
			await create(g);
			const [poll] = await rows(g.tenantId);

			const result = await act(g, "remove", { pollId: poll.id });

			expect(result.type).toBe("success");
			expect(result.raw).toContain("Poll deleted.");
			expect(await rows(g.tenantId)).toHaveLength(0);
		});
	});

	describe("bad", () => {
		it("refuses a poll with no question", async () => {
			const g = await grove();

			const result = await act(g, "create", { question: "   ", option_0: "a", option_1: "b" });

			expect(result.type).toBe("failure");
			expect(await rows(g.tenantId)).toHaveLength(0);
		});

		it("names the missing question with its own code", async () => {
			const g = await grove();

			const response = await request("/arbor/curios/polls?/create", {
				tenant: g.tenant,
				cookie: await signIn(undefined, { email: g.owner }),
				method: "POST",
				headers: {
					origin: `https://${g.tenant}.grove.place`,
					"content-type": "application/x-www-form-urlencoded",
				},
				body: "question=&option_0=a&option_1=b",
			});

			expect(await response.text()).toContain(CURIO_ERRORS.POLL_QUESTION_REQUIRED.code);
		});

		it("refuses a poll with only one answer to choose between", async () => {
			const g = await grove();

			const result = await act(g, "create", { question: "One way?", option_0: "only" });

			expect(result.type).toBe("failure");
			expect(await rows(g.tenantId)).toHaveLength(0);
		});

		it("refuses an action with no poll id", async () => {
			const g = await grove();

			const result = await act(g, "remove", {});

			expect(result.type).toBe("failure");
		});
	});

	describe("sad", () => {
		it("cannot archive another grove's poll", async () => {
			const mine = await grove();
			await create(mine, "Mine");
			const [poll] = await rows(mine.tenantId);

			const theirs = await grove("polls-neighbour@example.test");
			const result = await act(theirs, "archive", { pollId: poll.id });

			// The action scopes its lookup by tenant, so the id simply is not there.
			expect(result.type).toBe("failure");
			expect(result.status).toBe(404);
			expect((await rows(mine.tenantId))[0].status).not.toBe("archived");
		});

		it("cannot remove another grove's poll", async () => {
			const mine = await grove();
			await create(mine, "Mine again");
			const [poll] = await rows(mine.tenantId);

			const theirs = await grove("polls-neighbour-2@example.test");
			await act(theirs, "remove", { pollId: poll.id });

			expect(await rows(mine.tenantId)).toHaveLength(1);
		});

		it("renders an empty panel for a grove with no polls", async () => {
			const g = await grove();

			const fresh = await page("/arbor/curios/polls", {
				tenant: g.tenant,
				cookie: await signIn(undefined, { email: g.owner }),
			});

			expect(fresh.status).toBe(200);
		});
	});
});
