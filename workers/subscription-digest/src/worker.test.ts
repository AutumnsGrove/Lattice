import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import worker from "./worker";

/**
 * The digest run's bookkeeping (#1858, #1862, #1893).
 *
 * The subject is who has received what: each subscription carries its own mark,
 * a run sends only what came after it, and the mark moves only when the send
 * worked. A post must therefore survive one subscriber's run so another
 * subscriber's hour can still receive it — the bug in #1893 was a successful run
 * deleting the post for everyone else.
 *
 * The fake D1 below models `subscriptions` and `pending_notifications`, so the
 * assertions are about rows and marks rather than SQL text.
 */

const SCHEDULED_EVENT = {} as ScheduledEvent;
const CTX = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

/** The cron only looks at subscribers whose local hour is their preferred hour. */
const NOW_UTC_HOUR = new Date().getUTCHours();
const NOW_SECONDS = Math.floor(Date.now() / 1000);
const DAY = 24 * 60 * 60;

interface PendingRow {
	id: string;
	target_tenant_id: string;
	tenant_name: string;
	tenant_subdomain: string;
	post_slug: string;
	post_title: string;
	post_excerpt: string | null;
	post_image: string | null;
	published_at: number;
}

interface SubscriptionRow {
	subscription_id: string;
	user_id: string;
	email: string;
	target_tenant_id: string;
	last_digest_at: number | null;
	created_at: number;
}

function subscriptionRow(overrides: Partial<SubscriptionRow> = {}): SubscriptionRow {
	return {
		subscription_id: overrides.subscription_id ?? "sub-1",
		user_id: overrides.user_id ?? "user-1",
		email: overrides.email ?? "reader@example.test",
		target_tenant_id: overrides.target_tenant_id ?? "tenant-1",
		last_digest_at:
			overrides.last_digest_at === undefined ? NOW_SECONDS - DAY : overrides.last_digest_at,
		created_at: overrides.created_at ?? NOW_SECONDS - 30 * DAY,
	};
}

function pendingRow(overrides: Partial<PendingRow> = {}): PendingRow {
	return {
		id: overrides.id ?? crypto.randomUUID(),
		target_tenant_id: overrides.target_tenant_id ?? "tenant-1",
		tenant_name: "Dante's Grove",
		tenant_subdomain: "dantedino",
		post_slug: overrides.post_slug ?? "a-post",
		post_title: overrides.post_title ?? "A Post",
		post_excerpt: null,
		post_image: null,
		published_at: overrides.published_at ?? NOW_SECONDS - 60,
		...overrides,
	};
}

interface FakeDBOptions {
	subscriptions?: SubscriptionRow[];
	pending?: PendingRow[];
	/** What site_settings holds for this grove's reply-to address (#1865). */
	replyTo?: string | null;
}

/**
 * A D1 stand-in that owns the two tables the run touches, and interprets the
 * three statements that mutate them.
 */
function createFakeDB(options: FakeDBOptions = {}) {
	const subscriptions = (options.subscriptions ?? [subscriptionRow()]).map((row) => ({ ...row }));
	const pending = (options.pending ?? []).map((row) => ({ ...row }));

	const db = {
		pending,
		subscriptions,
		/** What the token unsubscribe removed, for assertions. */
		removedTokens: [] as string[],
		removedSubscriptions: [] as string[],
		prepare: vi.fn((sql: string) => {
			const statement = {
				args: [] as unknown[],
				bind(...args: unknown[]) {
					statement.args = args;
					return statement;
				},
				async all() {
					if (sql.includes("DISTINCT timezone")) {
						return { results: [{ timezone: "UTC", preferred_hour: NOW_UTC_HOUR }] };
					}
					if (sql.includes("FROM subscriptions")) {
						return { results: subscriptions.map((row) => ({ ...row })) };
					}
					if (sql.includes("FROM pending_notifications")) {
						const [tenantId, since] = statement.args as [string, number];
						const rows = pending
							.filter((row) => row.target_tenant_id === tenantId)
							.filter((row) => row.published_at > since)
							.sort((a, b) => a.published_at - b.published_at);
						return { results: rows.map((row) => ({ ...row })) };
					}
					return { results: [] };
				},
				async first() {
					if (sql.includes("FROM site_settings")) {
						return options.replyTo ? { setting_value: options.replyTo } : null;
					}
					if (sql.includes("SELECT token FROM subscription_unsubscribe_tokens")) {
						return { token: "unsubscribe-token" };
					}
					// The token lookup behind both the page and the one-click POST.
					if (sql.includes("ut.token = ?")) {
						return { id: "sub-1", grove_name: "Dante's Grove" };
					}
					return null;
				},
				async run() {
					const args = statement.args;

					if (
						sql.startsWith("DELETE FROM subscription_unsubscribe_tokens WHERE subscription_id = ?")
					) {
						db.removedTokens.push(args[0] as string);
						return { meta: { changes: 1 } };
					}

					if (sql.startsWith("DELETE FROM subscriptions WHERE id = ?")) {
						db.removedSubscriptions.push(args[0] as string);
						return { meta: { changes: 1 } };
					}

					if (sql.startsWith("UPDATE subscriptions SET last_digest_at")) {
						const [value, id] = args as [number, string];
						const row = subscriptions.find((entry) => entry.subscription_id === id);
						if (!row) return { meta: { changes: 0 } };
						row.last_digest_at = value;
						return { meta: { changes: 1 } };
					}

					if (sql.startsWith("DELETE FROM pending_notifications WHERE published_at < ?")) {
						const [cutoff] = args as [number];
						const before = pending.length;
						for (let i = pending.length - 1; i >= 0; i--) {
							if (pending[i].published_at < cutoff) pending.splice(i, 1);
						}
						return { meta: { changes: before - pending.length } };
					}

					return { meta: { changes: 0 } };
				},
			};
			return statement;
		}),
	};

	return db;
}

/** A Zephyr stand-in: every send answers `succeeds`, and the requests are recorded. */
function createZephyr(succeeds = true) {
	const sentRequests: {
		to: string;
		idempotencyKey?: string;
		posts?: string[];
		replyTo?: string;
	}[] = [];
	const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as {
			to: string;
			idempotencyKey?: string;
			replyTo?: string;
			data?: { posts?: { title: string }[] };
		};
		sentRequests.push({
			to: body.to,
			idempotencyKey: body.idempotencyKey,
			posts: body.data?.posts?.map((post) => post.title),
			replyTo: body.replyTo,
		});
		return new Response(JSON.stringify({ success: succeeds, messageId: "msg-1" }), {
			status: succeeds ? 200 : 502,
		});
	});

	return { fetch, sentRequests };
}

function createEnv(db: unknown, zephyr: unknown) {
	return {
		DB: db,
		ZEPHYR: zephyr,
		ZEPHYR_URL: "https://zephyr.internal",
		UNSUBSCRIBE_PAGE_URL: "https://grove.place/unsubscribe/grove",
		UNSUBSCRIBE_ONE_CLICK_URL: "https://email.grove.place/unsubscribe",
		ZEPHYR_API_KEY: "test-zephyr-key",
		PULSE: { fetch: vi.fn().mockResolvedValue(new Response("{}")) },
	} as never;
}

async function run(env: unknown) {
	return worker.scheduled(SCHEDULED_EVENT, env as never, CTX);
}

describe("scheduled", () => {
	it("refuses to run without ZEPHYR_API_KEY", async () => {
		const db = createFakeDB();
		const zephyr = createZephyr();
		const pulse = { fetch: vi.fn().mockResolvedValue(new Response("{}")) };
		const env = createEnv(db, zephyr);

		await expect(run({ ...(env as object), ZEPHYR_API_KEY: "", PULSE: pulse })).rejects.toThrow(
			/ZEPHYR_API_KEY is not set/,
		);

		expect(zephyr.fetch).not.toHaveBeenCalled();

		const pulseRequest = pulse.fetch.mock.calls[0]?.[0] as Request | undefined;
		const payload = (await pulseRequest!.json()) as {
			events: { event: string; metadata?: Record<string, unknown> }[];
		};
		expect(payload.events[0]?.event).toBe("error.server");
		expect(payload.events[0]?.metadata).toMatchObject({ reason: "missing_zephyr_api_key" });
	});

	it("runs and sends nothing when nobody is eligible", async () => {
		const db = createFakeDB({ subscriptions: [] });
		const zephyr = createZephyr();

		await expect(run(createEnv(db, zephyr))).resolves.toBeUndefined();

		expect(zephyr.fetch).not.toHaveBeenCalled();
	});

	it("sends only the posts published after the subscriber's mark", async () => {
		const db = createFakeDB({
			subscriptions: [subscriptionRow({ last_digest_at: NOW_SECONDS - 3600 })],
			pending: [
				pendingRow({ post_title: "Already Sent", published_at: NOW_SECONDS - 7200 }),
				pendingRow({ post_title: "New This Hour", published_at: NOW_SECONDS - 60 }),
			],
		});
		const zephyr = createZephyr(true);

		await run(createEnv(db, zephyr));

		expect(zephyr.sentRequests).toHaveLength(1);
		expect(zephyr.sentRequests[0].posts).toEqual(["New This Hour"]);
		expect(db.subscriptions[0].last_digest_at).toBe(NOW_SECONDS - 60);
	});

	it("leaves the post for the next timezone after one run delivers it (#1893)", async () => {
		// A single pending post, moving through two runs: New York's hour, then
		// London's. The first run used to delete the row and end London's chances.
		const pending = [pendingRow({ post_title: "For Everyone", published_at: NOW_SECONDS - 60 })];

		const firstRun = createFakeDB({
			pending,
			subscriptions: [subscriptionRow({ subscription_id: "ny", email: "ny@example.test" })],
		});
		await run(createEnv(firstRun, createZephyr(true)));
		expect(firstRun.pending).toHaveLength(1);

		const secondRun = createFakeDB({
			pending: firstRun.pending,
			subscriptions: [subscriptionRow({ subscription_id: "london", email: "ldn@example.test" })],
		});
		const secondZephyr = createZephyr(true);
		await run(createEnv(secondRun, secondZephyr));

		expect(secondZephyr.sentRequests.map((request) => request.to)).toEqual(["ldn@example.test"]);
		expect(secondZephyr.sentRequests[0].posts).toEqual(["For Everyone"]);
	});

	it("does not move the mark when the send fails", async () => {
		const mark = NOW_SECONDS - DAY;
		const db = createFakeDB({
			subscriptions: [subscriptionRow({ last_digest_at: mark })],
			pending: [pendingRow({ published_at: NOW_SECONDS - 60 })],
		});
		const zephyr = createZephyr(false);

		await run(createEnv(db, zephyr));

		expect(db.subscriptions[0].last_digest_at).toBe(mark);
	});

	it("retries the same posts under the same idempotency key", async () => {
		const row = pendingRow({ post_slug: "same-post", published_at: NOW_SECONDS - 60 });
		const mark = NOW_SECONDS - DAY;
		const db = createFakeDB({
			subscriptions: [subscriptionRow({ last_digest_at: mark })],
			pending: [row],
		});
		const zephyr = createZephyr(false);

		await run(createEnv(db, zephyr));
		await run(createEnv(db, zephyr));

		expect(zephyr.sentRequests).toHaveLength(2);
		expect(zephyr.sentRequests[1].idempotencyKey).toBe(zephyr.sentRequests[0].idempotencyKey);
	});

	it("gives a different batch a different idempotency key", async () => {
		const first = createFakeDB({
			subscriptions: [subscriptionRow()],
			pending: [pendingRow({ published_at: NOW_SECONDS - 60 })],
		});
		const zephyrFirst = createZephyr(true);
		await run(createEnv(first, zephyrFirst));

		const second = createFakeDB({
			subscriptions: [subscriptionRow()],
			pending: [pendingRow({ published_at: NOW_SECONDS - 60 })],
		});
		const zephyrSecond = createZephyr(true);
		await run(createEnv(second, zephyrSecond));

		const keyOne = zephyrFirst.sentRequests[0].idempotencyKey;
		const keyTwo = zephyrSecond.sentRequests[0].idempotencyKey;

		expect(keyOne).toMatch(/^sub-digest:user-1:tenant-1:/);
		expect(keyTwo).toMatch(/^sub-digest:user-1:tenant-1:/);
		expect(keyTwo).not.toBe(keyOne);
	});

	it("ages out posts past the retention window", async () => {
		const db = createFakeDB({
			subscriptions: [subscriptionRow()],
			pending: [
				pendingRow({ post_title: "Ancient", published_at: NOW_SECONDS - 400 * DAY }),
				pendingRow({ post_title: "Recent", published_at: NOW_SECONDS - 60 }),
			],
		});

		await run(createEnv(db, createZephyr(true)));

		expect(db.pending.map((row) => row.post_title)).toEqual(["Recent"]);
	});
});

describe("one-click unsubscribe", () => {
	const ONE_CLICK = "https://email.grove.place/unsubscribe";

	function request(method: string, token?: string, path = "/unsubscribe") {
		const url = token ? `${ONE_CLICK}?token=${encodeURIComponent(token)}` : ONE_CLICK;
		return new Request(path === "/unsubscribe" ? url : `https://email.grove.place${path}`, {
			method,
			// Exactly what a Gmail POST looks like: a form content type, no Origin,
			// and the RFC 8058 body. SvelteKit refuses this before app code runs.
			...(method === "POST"
				? {
						headers: { "Content-Type": "application/x-www-form-urlencoded" },
						body: "List-Unsubscribe=One-Click",
					}
				: {}),
		});
	}

	it("unsubscribes on the POST a mail client sends", async () => {
		const db = createFakeDB();
		const env = createEnv(db, createZephyr());

		const response = await worker.fetch(request("POST", "the-token"), env);

		expect(response.status).toBe(200);
		expect(db.removedTokens).toEqual(["sub-1"]);
		expect(db.removedSubscriptions).toEqual(["sub-1"]);
	});

	it("still answers 200 when the token no longer matches", async () => {
		// A 4xx would make the client retry; a token that never matched cannot mean
		// "still subscribed". The endpoint has nothing left to do either way.
		const db = createFakeDB();
		vi.mocked(db.prepare).mockImplementation((sql: string) => {
			const statement = {
				bind: () => statement,
				first: async () => null,
				run: async () => ({ meta: { changes: 0 } }),
				all: async () => ({ results: [] }),
			};
			void sql;
			return statement as never;
		});

		const response = await worker.fetch(
			request("POST", "used-token"),
			createEnv(db, createZephyr()),
		);

		expect(response.status).toBe(200);
	});

	it("sends a human who clicks the link to the page instead", async () => {
		const db = createFakeDB();

		const response = await worker.fetch(request("GET", "the-token"), createEnv(db, createZephyr()));

		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(
			"https://grove.place/unsubscribe/grove?token=the-token",
		);
		// A GET must not unsubscribe: mail clients prefetch links.
		expect(db.removedSubscriptions).toEqual([]);
	});

	it("rejects a request with no token", async () => {
		const response = await worker.fetch(request("POST"), createEnv(createFakeDB(), createZephyr()));

		expect(response.status).toBe(400);
	});

	it("admits only GET and POST on that path", async () => {
		const response = await worker.fetch(
			request("PUT", "the-token"),
			createEnv(createFakeDB(), createZephyr()),
		);

		expect(response.status).toBe(405);
		expect(response.headers.get("allow")).toBe("GET, POST");
	});

	it("404s every other path", async () => {
		const response = await worker.fetch(
			request("POST", "the-token", "/anything-else"),
			createEnv(createFakeDB(), createZephyr()),
		);

		expect(response.status).toBe(404);
	});
});

/** Vitest runs from this package's root, so the config is a plain relative path. */
const WRANGLER_CONFIG = "wrangler.toml";

describe("wrangler config", () => {
	/**
	 * The custom domain is the only thing serving the one-click endpoint, and in
	 * TOML a key written after a `[[table]]` header belongs to that table. A
	 * `routes` line under `[[d1_databases]]` is accepted by every parser and read
	 * by none, so the worker would deploy without the hostname while every digest
	 * pointed at it (#1861).
	 */
	it("declares the unsubscribe route above the first table header", () => {
		const config = readFileSync(WRANGLER_CONFIG, "utf8");
		const firstTableHeader = config.search(/^\s*\[/m);
		const routeLine = config.indexOf("routes =");

		expect(routeLine).toBeGreaterThan(-1);
		expect(routeLine).toBeLessThan(firstTableHeader);
	});

	/**
	 * A zone route, not a custom domain. grove-router owns `*.grove.place/*`, and
	 * a custom domain here did not take precedence over it — email.grove.place
	 * answered with Aspen's tenant 404 while the deploy said the domain was
	 * attached. A more specific route wins, which is how amber-api works.
	 */
	it("declares a more specific zone route than grove-router's wildcard", () => {
		const config = readFileSync(WRANGLER_CONFIG, "utf8");

		expect(config).toContain('pattern = "email.grove.place/*", zone_name = "grove.place"');
		expect(config).not.toContain("custom_domain = true");
	});

	it("points the mail headers at that hostname", () => {
		const config = readFileSync(WRANGLER_CONFIG, "utf8");

		expect(config).toContain('UNSUBSCRIBE_ONE_CLICK_URL = "https://email.grove.place/unsubscribe"');
	});
});

describe("replies reach the author, not the platform (#1865)", () => {
	it("sets Reply-To when the grove published an address", async () => {
		const db = createFakeDB({
			pending: [pendingRow()],
			replyTo: "dante@example.com",
		});
		const zephyr = createZephyr(true);

		await run(createEnv(db, zephyr));

		expect(zephyr.sentRequests[0].replyTo).toBe("dante@example.com");
	});

	it("sends no Reply-To when it has not, so replies reach Grove", async () => {
		// The owner's account address is the login identity. Publishing it to every
		// subscriber is not something to do on their behalf.
		const db = createFakeDB({ pending: [pendingRow()], replyTo: null });
		const zephyr = createZephyr(true);

		await run(createEnv(db, zephyr));

		expect(zephyr.sentRequests[0].replyTo).toBeUndefined();
	});
});
