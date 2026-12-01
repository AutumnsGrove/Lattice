/**
 * Who may write to a grove's arbor, through the real worker.
 *
 * This is the regression test for a hole that was open in production shape:
 * `+layout.server.ts` redirects an anonymous visitor and refuses a visitor who
 * does not own the grove, but SvelteKit runs a **form action before the load
 * functions**, so the layout never protected a write. `locals.tenantId` comes
 * from the request's subdomain, not the session, so an action that only read it
 * wrote whatever grove it was pointed at.
 *
 * Before the guard, an anonymous POST set another grove's gallery title, its
 * guestbook prompt, its timeline owner name, and its reply-to address.
 *
 * Every case below is `anonymous` (no cookie at all) or `stranger` (signed in,
 * but not the owner) — the two callers the layout's redirect was believed to
 * cover. `owner` is the control: without it a test could pass because the
 * action broke for everyone.
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTenant, request, signIn, tenantIdFor } from "./harness";

const OWNER = "arbor-owner@example.test";
const STRANGER = "arbor-stranger@example.test";

interface Grove {
	tenant: string;
	tenantId: string;
}

/**
 * A grove, and nobody signed in.
 *
 * Cookies are taken per test rather than up front: signing in twice in one test
 * leaves whichever session came second, so a helper that prepared both would
 * quietly hand the stranger's cookie to the owner control.
 */
async function grove(): Promise<Grove> {
	const tenant = await createTenant({ ownerEmail: OWNER });
	return { tenant, tenantId: await tenantIdFor(tenant) };
}

const ownerIn = () => signIn(undefined, { email: OWNER });
const strangerIn = () => signIn(undefined, { email: STRANGER });

/** A form-action POST. `cookie` undefined means no session at all. */
function post(g: Grove, path: string, body: string, cookie?: string) {
	return request(path, {
		tenant: g.tenant,
		...(cookie ? { cookie } : {}),
		method: "POST",
		headers: {
			origin: `https://${g.tenant}.grove.place`,
			"content-type": "application/x-www-form-urlencoded",
		},
		body,
	});
}

/**
 * The action result, unpacked.
 *
 * An un-enhanced POST answers 200 with `{type, status, data}` even when the
 * action returned `fail(403, …)` — so the assertion has to read the envelope,
 * not the HTTP status. A test that checked `status === 403` here would pass
 * while the write went through.
 */
async function result(response: Response) {
	const text = await response.text();
	try {
		const parsed = JSON.parse(text) as { type?: string; status?: number };
		return { type: parsed.type ?? null, status: parsed.status ?? null };
	} catch {
		return { type: null, status: response.status };
	}
}

async function refused(g: Grove, path: string, body: string, cookie?: string) {
	return (await result(await post(g, path, body, cookie))).type === "failure";
}

describe("arbor form actions ask who is writing", () => {
	describe("gallery", () => {
		const PATH = "/arbor/curios/gallery?/save";
		const BODY = "galleryTitle=DEFACED&enabled=true";

		it("refuses an anonymous save", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY)).toBe(true);
			expect(await galleryTitle(g.tenantId)).toBeNull();
		});

		it("refuses a save from someone who does not own the grove", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY, await strangerIn())).toBe(true);
			expect(await galleryTitle(g.tenantId)).toBeNull();
		});

		it("still saves for the owner", async () => {
			const g = await grove();
			expect(await refused(g, PATH, "galleryTitle=Photographs", await ownerIn())).toBe(false);
			expect(await galleryTitle(g.tenantId)).toBe("Photographs");
		});
	});

	describe("guestbook", () => {
		const PATH = "/arbor/curios/guestbook?/save";
		const BODY = "customPrompt=PWNED";

		it("refuses an anonymous save", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY)).toBe(true);
			expect(await guestbookPrompt(g.tenantId)).toBeNull();
		});

		it("refuses a save from someone who does not own the grove", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY, await strangerIn())).toBe(true);
			expect(await guestbookPrompt(g.tenantId)).toBeNull();
		});

		it("still saves for the owner", async () => {
			const g = await grove();
			expect(await refused(g, PATH, "customPrompt=Sign here", await ownerIn())).toBe(false);
			expect(await guestbookPrompt(g.tenantId)).toBe("Sign here");
		});
	});

	describe("timeline", () => {
		const PATH = "/arbor/curios/timeline?/save";
		const BODY = "ownerName=PWNED";

		it("refuses an anonymous save", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY)).toBe(true);
			expect(await timelineOwnerName(g.tenantId)).toBeNull();
		});

		it("refuses a save from someone who does not own the grove", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY, await strangerIn())).toBe(true);
			expect(await timelineOwnerName(g.tenantId)).toBeNull();
		});

		it("still saves for the owner", async () => {
			const g = await grove();
			expect(await refused(g, PATH, "ownerName=Autumn", await ownerIn())).toBe(false);
			expect(await timelineOwnerName(g.tenantId)).toBe("Autumn");
		});
	});

	describe("subscribers", () => {
		const PATH = "/arbor/subscribers?/saveReplyTo";
		const BODY = "replyTo=attacker%40evil.test";

		it("refuses an anonymous reply-to", async () => {
			// The worst of the set: a reply-to an attacker controls redirects the
			// owner's replies to their own subscribers.
			const g = await grove();
			expect(await refused(g, PATH, BODY)).toBe(true);
			expect(await replyTo(g.tenantId)).toBeNull();
		});

		it("refuses a reply-to from someone who does not own the grove", async () => {
			const g = await grove();
			expect(await refused(g, PATH, BODY, await strangerIn())).toBe(true);
			expect(await replyTo(g.tenantId)).toBeNull();
		});

		it("still saves for the owner", async () => {
			const g = await grove();
			expect(await refused(g, PATH, "replyTo=owner%40example.test", await ownerIn())).toBe(false);
			expect(await replyTo(g.tenantId)).toBe("owner@example.test");
		});
	});

	describe("settings", () => {
		it("refuses an anonymous AI setting", async () => {
			const g = await grove();
			const refusedWrite = await refused(g, "/arbor/settings/ai?/save", "provider=openrouter");
			expect(refusedWrite).toBe(true);
		});

		it("refuses an AI setting from someone who does not own the grove", async () => {
			// This one is subtler than the panels: it already required a session,
			// so it looked guarded — but any signed-in Wanderer has a session.
			const g = await grove();
			const refusedWrite = await refused(
				g,
				"/arbor/settings/ai?/save",
				"provider=openrouter",
				await strangerIn(),
			);
			expect(refusedWrite).toBe(true);
		});
	});
});

// ── what landed ─────────────────────────────────────────────────────────────

async function galleryTitle(tenantId: string) {
	const row = await env.CURIO_DB.prepare(
		"SELECT gallery_title FROM gallery_curio_config WHERE tenant_id = ?",
	)
		.bind(tenantId)
		.first<{ gallery_title: string | null }>();
	return row?.gallery_title ?? null;
}

async function guestbookPrompt(tenantId: string) {
	const row = await env.CURIO_DB.prepare(
		"SELECT custom_prompt FROM guestbook_config WHERE tenant_id = ?",
	)
		.bind(tenantId)
		.first<{ custom_prompt: string | null }>();
	return row?.custom_prompt ?? null;
}

async function timelineOwnerName(tenantId: string) {
	const row = await env.CURIO_DB.prepare(
		"SELECT owner_name FROM timeline_curio_config WHERE tenant_id = ?",
	)
		.bind(tenantId)
		.first<{ owner_name: string | null }>();
	return row?.owner_name ?? null;
}

async function replyTo(tenantId: string) {
	const row = await env.DB.prepare(
		"SELECT setting_value FROM site_settings WHERE tenant_id = ? AND setting_key = 'reply_to_email'",
	)
		.bind(tenantId)
		.first<{ setting_value: string }>();
	return row?.setting_value ?? null;
}
