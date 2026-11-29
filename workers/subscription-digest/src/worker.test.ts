import { describe, expect, it, vi } from "vitest";
import worker from "./worker";

/**
 * The digest run's bookkeeping (#1858, #1862).
 *
 * The subject here is what happens to `pending_notifications` around a send: a
 * row may only be cleared when every subscriber in the run was reached, a failed
 * run must leave it for the next one, and a row that keeps failing must eventually
 * be dropped on purpose rather than living in the table forever.
 *
 * The fake D1 below models just those two tables, so the assertions can be about
 * rows and attempts instead of the SQL text.
 */

const SCHEDULED_EVENT = {} as ScheduledEvent;
const CTX = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

/** The cron only looks at subscribers whose local hour is their preferred hour. */
const NOW_UTC_HOUR = new Date().getUTCHours();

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
	attempts: number;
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
		published_at: Math.floor(Date.now() / 1000),
		attempts: overrides.attempts ?? 0,
		...overrides,
	};
}

interface FakeDBOptions {
	subscribers?: {
		subscription_id: string;
		user_id: string;
		email: string;
		target_tenant_id: string;
	}[];
	pending?: PendingRow[];
}

/**
 * A D1 stand-in that owns the `pending_notifications` rows the way the real
 * table would: deletes remove them, the attempts update increments them.
 */
function createFakeDB(options: FakeDBOptions = {}) {
	const pending = (options.pending ?? []).map((row) => ({ ...row }));
	const subscribers = options.subscribers ?? [
		{
			subscription_id: "sub-1",
			user_id: "user-1",
			email: "reader@example.test",
			target_tenant_id: "tenant-1",
		},
	];

	const db = {
		/** The rows still waiting after a run, for assertions. */
		pending,
		prepare: vi.fn((sql: string) => {
			const statement = {
				args: [] as unknown[],
				bind(...args: unknown[]) {
					statement.args = args;
					return statement;
				},
				async all() {
					if (sql.includes("DISTINCT timezone")) {
						return {
							results: [{ timezone: "UTC", preferred_hour: NOW_UTC_HOUR }],
						};
					}
					if (sql.includes("FROM subscriptions")) {
						return { results: subscribers };
					}
					if (sql.includes("FROM pending_notifications")) {
						return { results: pending.map((row) => ({ ...row })) };
					}
					return { results: [] };
				},
				async first() {
					if (sql.includes("subscription_unsubscribe_tokens")) {
						return { token: "unsubscribe-token" };
					}
					return null;
				},
				async run() {
					const args = statement.args;

					if (sql.startsWith("DELETE FROM pending_notifications WHERE id IN")) {
						const ids = new Set(args as string[]);
						const before = pending.length;
						for (let i = pending.length - 1; i >= 0; i--) {
							if (ids.has(pending[i].id)) pending.splice(i, 1);
						}
						return { meta: { changes: before - pending.length } };
					}

					if (sql.startsWith("UPDATE pending_notifications SET attempts")) {
						const ids = new Set(args as string[]);
						for (const row of pending) {
							if (ids.has(row.id)) row.attempts += 1;
						}
						return { meta: { changes: ids.size } };
					}

					if (sql.startsWith("DELETE FROM pending_notifications WHERE attempts >= ?")) {
						const [limit, ...ids] = args as [number, ...string[]];
						const keep = new Set(ids);
						const before = pending.length;
						for (let i = pending.length - 1; i >= 0; i--) {
							if (keep.has(pending[i].id) && pending[i].attempts >= limit) {
								pending.splice(i, 1);
							}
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

/** A Zephyr stand-in: every send answers `succeeds`, and the keys are recorded. */
function createZephyr(succeeds = true) {
	const sentRequests: { to: string; idempotencyKey?: string }[] = [];
	const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as {
			to: string;
			idempotencyKey?: string;
		};
		sentRequests.push({ to: body.to, idempotencyKey: body.idempotencyKey });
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
		UNSUBSCRIBE_BASE_URL: "https://grove.place/unsubscribe/grove",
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
		const db = createFakeDB({ subscribers: [] });
		const zephyr = createZephyr();

		await expect(run(createEnv(db, zephyr))).resolves.toBeUndefined();

		expect(zephyr.fetch).not.toHaveBeenCalled();
	});

	it("clears the posts once every subscriber has been reached", async () => {
		const posts = [pendingRow({ post_slug: "first" }), pendingRow({ post_slug: "second" })];
		const db = createFakeDB({
			pending: posts,
			subscribers: [
				{
					subscription_id: "sub-1",
					user_id: "user-1",
					email: "a@example.test",
					target_tenant_id: "tenant-1",
				},
				{
					subscription_id: "sub-2",
					user_id: "user-2",
					email: "b@example.test",
					target_tenant_id: "tenant-1",
				},
			],
		});
		const zephyr = createZephyr(true);

		await run(createEnv(db, zephyr));

		expect(zephyr.sentRequests).toHaveLength(2);
		expect(db.pending).toHaveLength(0);
	});

	it("keeps the post and counts an attempt when a send fails", async () => {
		const db = createFakeDB({ pending: [pendingRow()] });
		const zephyr = createZephyr(false);

		await run(createEnv(db, zephyr));

		expect(db.pending).toHaveLength(1);
		expect(db.pending[0].attempts).toBe(1);
	});

	it("gives up on a post after MAX_ATTEMPTS failed runs", async () => {
		const db = createFakeDB({ pending: [pendingRow({ attempts: 2 })] });
		const zephyr = createZephyr(false);

		await run(createEnv(db, zephyr));

		expect(db.pending).toHaveLength(0);
	});

	it("gives a different batch a different idempotency key", async () => {
		const first = createFakeDB({ pending: [pendingRow({ post_slug: "monday" })] });
		const zephyrFirst = createZephyr(true);
		await run(createEnv(first, zephyrFirst));

		const second = createFakeDB({ pending: [pendingRow({ post_slug: "monday-again" })] });
		const zephyrSecond = createZephyr(true);
		await run(createEnv(second, zephyrSecond));

		const [keyOne] = zephyrFirst.sentRequests.map((request) => request.idempotencyKey);
		const [keyTwo] = zephyrSecond.sentRequests.map((request) => request.idempotencyKey);

		expect(keyOne).toMatch(/^sub-digest:user-1:tenant-1:/);
		expect(keyTwo).toMatch(/^sub-digest:user-1:tenant-1:/);
		expect(keyTwo).not.toBe(keyOne);
	});

	it("retries the same batch with the same idempotency key", async () => {
		const row = pendingRow({ post_slug: "same-post" });
		const zephyr = createZephyr(false);

		// First run fails, so the row survives.
		const db = createFakeDB({ pending: [row] });
		await run(createEnv(db, zephyr));
		const failedKey = zephyr.sentRequests[0].idempotencyKey;

		// Second run, same row, still failing. Same key means Resend dedupes
		// rather than delivering the post twice if the first attempt half-landed.
		await run(createEnv(db, zephyr));
		const retriedKey = zephyr.sentRequests[1].idempotencyKey;

		expect(db.pending[0].attempts).toBe(2);
		expect(retriedKey).toBe(failedKey);
	});
});
