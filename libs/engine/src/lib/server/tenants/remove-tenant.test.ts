import { describe, it, expect, vi } from "vitest";
import {
	formatRemovalPlan,
	formatRemovalResult,
	planTenantRemoval,
	removeTenant,
	type RemovalDatabase,
} from "./remove-tenant";
import { TENANT_TABLE_REGISTRY } from "./tenant-tables";

/**
 * A tiny in-memory stand-in for the three databases.
 *
 * It understands exactly the three statement shapes removeTenant issues —
 * count, delete, audit insert — so the tests assert behaviour rather than SQL
 * string matching.
 */
interface FakeDb {
	rows: Record<string, string[]>;
	counts: number;
	deletes: { table: string; column: string; value: string }[];
	auditInserts: number;
	failDeleteOn?: string;
}

function fakeDb(seed: Record<string, string[]> = {}): { db: RemovalDatabase; state: FakeDb } {
	const state: FakeDb = { rows: { ...seed }, counts: 0, deletes: [], auditInserts: 0 };

	const db: RemovalDatabase = {
		prepare(sql: string) {
			const trimmed = sql.trim();
			return {
				bind(...params: unknown[]) {
					const value = String(params[0] ?? "");
					return {
						async first<T>() {
							state.counts++;
							// The subscriber-token statements reach through a subquery, which
							// the generic shape cannot read. They are counted against the email
							// they were issued for, which is what the removal cares about.
							if (/subscription_unsubscribe_tokens/.test(trimmed) && /IN \(SELECT/.test(trimmed)) {
								const n = (state.rows.subscription_unsubscribe_tokens ?? []).filter(
									(row) => row === `email=${value}`,
								).length;
								return { n } as T;
							}
							const match = /FROM (\w+) WHERE (?:LOWER\()?(\w+)\)? = \?/.exec(trimmed);
							if (!match) return { n: 0 } as T;
							const [, table, column] = match;
							const mine = state.rows[table] ?? [];
							// The fake keys rows by "<column>=<value>" so both tenant_id
							// and alternate columns behave the same way.
							const n = mine.filter((row) => row === `${column}=${value}` || row === value).length;
							return { n } as T;
						},
						async all<R>() {
							return { results: [] as R[] };
						},
						async run() {
							if (trimmed.startsWith("INSERT INTO audit_log")) {
								state.auditInserts++;
								return {};
							}
							if (
								/DELETE FROM subscription_unsubscribe_tokens/.test(trimmed) &&
								/IN \(SELECT/.test(trimmed)
							) {
								state.deletes.push({
									table: "subscription_unsubscribe_tokens",
									column: "email",
									value,
								});
								state.rows.subscription_unsubscribe_tokens = (
									state.rows.subscription_unsubscribe_tokens ?? []
								).filter((row) => row !== `email=${value}`);
								return {};
							}
							const match = /DELETE FROM (\w+) WHERE (?:LOWER\()?(\w+)\)? = \?/.exec(trimmed);
							if (!match) return {};
							const [, table, column] = match;
							if (state.failDeleteOn === table) throw new Error(`boom: ${table}`);
							state.deletes.push({ table, column, value });
							state.rows[table] = (state.rows[table] ?? []).filter(
								(row) => row !== `${column}=${value}` && row !== value,
							);
							return {};
						},
					};
				},
			};
		},
	};

	return { db, state };
}

const target = { tenantId: "t-1", subdomain: "tianjidu", email: "spam@example.com" };

function seedForTenant(): Record<string, string[]> {
	return {
		posts: ["tenant_id=t-1", "tenant_id=t-1", "tenant_id=other"],
		comments: ["tenant_id=t-1"],
		pages: ["tenant_id=t-1"],
		friends: ["tenant_id=t-1", "friend_tenant_id=t-1"],
		pending_notifications: ["target_tenant_id=t-1"],
		audit_log: ["tenant_id=t-1"],
	};
}

describe("planTenantRemoval", () => {
	it("counts every registered table, including the ones with nothing in them", async () => {
		const engine = fakeDb();
		const curios = fakeDb();
		const plan = await planTenantRemoval({ engine: engine.db, curios: curios.db }, target);

		// One count per tenant column per registered table, plus the tenants row
		// itself (keyed on id, so a tenant_id sweep would never reach it), plus the
		// two person-scoped counts: their subscriptions and their tokens (#1866).
		const expectedCounts =
			TENANT_TABLE_REGISTRY.filter(
				(e) => e.database === "engine" || e.database === "curios",
			).reduce((sum, e) => sum + e.columns.length, 0) + 3;
		expect(engine.state.counts + curios.state.counts).toBe(expectedCounts);
	});

	it("reports the rows it would remove, and the audit rows it would keep", async () => {
		const engine = fakeDb(seedForTenant());
		const curios = fakeDb();

		const plan = await planTenantRemoval({ engine: engine.db, curios: curios.db }, target);
		const byTable = new Map(plan.tables.map((t) => [t.table, t]));

		expect(byTable.get("posts")?.rows).toBe(2); // the other tenant's post is not counted
		expect(byTable.get("friends")?.rows).toBe(2); // both sides of the friendship
		expect(byTable.get("pending_notifications")?.rows).toBe(1); // the alternate column
		expect(byTable.get("audit_log")).toMatchObject({ rows: 1, retained: true });

		// posts 2 + comments 1 + pages 1 + friends 2 + pending_notifications 1.
		// Audit rows are counted but excluded from the total.
		expect(plan.totalRows).toBe(7);
	});

	it("says which databases it could not reach instead of silently skipping them", async () => {
		const engine = fakeDb();
		const plan = await planTenantRemoval({ engine: engine.db }, target);

		expect(plan.skippedDatabases).toContain("curios");
		expect(plan.skippedDatabases).toContain("observability");
		expect(plan.skippedDatabases).not.toContain("engine");
	});
});

describe("removeTenant", () => {
	it("refuses to run without a reason", async () => {
		const engine = fakeDb();
		await expect(
			removeTenant({ engine: engine.db }, target, { reason: "  ", dryRun: false }),
		).rejects.toThrow(/reason/i);
	});

	it("is a dry run unless told otherwise", async () => {
		const engine = fakeDb(seedForTenant());
		const result = await removeTenant({ engine: engine.db }, target, { reason: "test" });

		expect(result.dryRun).toBe(true);
		expect(engine.state.deletes).toHaveLength(0);
		expect(engine.state.auditInserts).toBe(0);
	});

	it("says 'Would remove' on a dry run, not 'Removed'", async () => {
		// A dry run prints the same block. Claiming it removed anything is how an
		// operator skims the output and believes the tenant is gone.
		const engine = fakeDb(seedForTenant());
		const result = await removeTenant({ engine: engine.db }, target, { reason: "test" });

		expect(formatRemovalResult(result).startsWith("Would remove")).toBe(true);
	});

	it("deletes from every registered table and verifies nothing survived", async () => {
		const engine = fakeDb(seedForTenant());
		const curios = fakeDb({ guestbook_entries: ["tenant_id=t-1"] });
		const observability = fakeDb({ pulse_events: ["tenant_id=t-1"] });

		const result = await removeTenant(
			{ engine: engine.db, curios: curios.db, observability: observability.db },
			target,
			{ reason: "link farm", dryRun: false, actor: "autumn" },
		);

		expect(result.dryRun).toBe(false);
		expect(result.leftovers).toEqual([]);
		expect(result.auditRecorded).toBe(true);
		// Intent before the sweep, outcome after it: a half-finished removal must
		// leave a record of what it was trying to do.
		expect(engine.state.auditInserts).toBe(2);
		expect(result.tenantRowDeleted).toBe(true);
		expect(engine.state.deletes.some((d) => d.table === "tenants" && d.column === "id")).toBe(true);

		// The tenant's audit rows are kept — that record outlives the tenant.
		expect(engine.state.deletes.some((d) => d.table === "audit_log")).toBe(false);

		// Both friendship columns were swept.
		const friendDeletes = engine.state.deletes.filter((d) => d.table === "friends");
		expect(friendDeletes.map((d) => d.column).sort()).toEqual(["friend_tenant_id", "tenant_id"]);

		// Alternate-column tables were swept by their own column.
		expect(engine.state.deletes.find((d) => d.table === "pending_notifications")?.column).toBe(
			"target_tenant_id",
		);
	});

	it("reports leftovers rather than claiming success", async () => {
		const engine = fakeDb(seedForTenant());
		// Simulate a table that refuses to clear — a foreign key, a typo'd column,
		// a row somebody re-inserted mid-sweep.
		const stubborn: RemovalDatabase = {
			prepare(sql: string) {
				if (/DELETE FROM posts/.test(sql)) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => ({}),
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const result = await removeTenant({ engine: stubborn }, target, {
			reason: "link farm",
			dryRun: false,
		});

		expect(result.leftovers.map((l) => l.table)).toContain("posts");
		expect(formatRemovalResult(result)).toContain("incomplete");
	});

	it("keeps the login when the tenant sweep failed, so the blog still has an owner", async () => {
		// The tenants row was kept for a retry. Deleting the identity now removes the
		// only way back into a blog that still exists — and on the retry,
		// `engine.users.groveauth_id` may already be gone, leaving only the address.
		const engine = fakeDb(seedForTenant());
		const failing: RemovalDatabase = {
			prepare(sql: string) {
				if (/DELETE FROM pages/.test(sql)) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => {
								throw new Error("fk violation");
							},
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const deleteIdentity = vi.fn(async () => 3);
		const result = await removeTenant({ engine: failing }, target, {
			reason: "link farm",
			dryRun: false,
			deleteIdentity,
		});

		expect(result.tenantRowDeleted).toBe(false);
		expect(deleteIdentity).not.toHaveBeenCalled();
		expect(result.identitiesDeleted).toBe(0);
		expect(formatRemovalResult(result)).toContain("would lock the person out");
	});

	it("deletes the login even when only the cache eviction failed", async () => {
		// The rows are gone and the blog is not coming back. A warm cache is a flush
		// away, not a reason to leave somebody's login intact — and reporting it as
		// "the tenant sweep failed" would be the wrong reason besides.
		const engine = fakeDb(seedForTenant());
		const deleteIdentity = vi.fn(async () => 2);

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			evictCache: async () => {
				throw new Error("DO unavailable");
			},
			deleteIdentity,
		});

		expect(deleteIdentity).toHaveBeenCalled();
		expect(result.identitiesDeleted).toBe(2);
		expect(result.failures.map((f) => f.table)).toContain("tenant_do");
		// The message is about the cache, not about the sweep.
		expect(result.failures.some((f) => /tenant sweep failed/.test(f.error))).toBe(false);
	});

	it("runs the outside-the-database work in order and reports what it skipped", async () => {
		const engine = fakeDb(seedForTenant());
		const order: string[] = [];

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			evictCache: async () => {
				order.push("evict");
			},
			deleteIdentity: async () => {
				order.push("identity");
				return 3;
			},
			deleteR2: async () => {
				order.push("r2");
				return 2;
			},
			notify: async () => {
				order.push("notify");
			},
		});

		expect(order).toEqual(["evict", "identity", "r2", "notify"]);
		expect(result.cacheEvicted).toBe(true);
		expect(result.identitiesDeleted).toBe(3);
		expect(result.r2ObjectsDeleted).toBe(2);
		expect(result.notified).toBe(true);
	});

	it("keeps sweeping past a failing statement and reports it", async () => {
		const engine = fakeDb(seedForTenant());
		const failing: RemovalDatabase = {
			prepare(sql: string) {
				if (/DELETE FROM pages/.test(sql)) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => {
								throw new Error("fk violation");
							},
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const result = await removeTenant({ engine: failing }, target, {
			reason: "link farm",
			dryRun: false,
		});

		// One constraint must not strand the rest of the tenant's data.
		expect(result.failures.map((f) => f.table)).toContain("pages");
		expect(result.leftovers.map((l) => l.table)).toContain("pages");
		expect(engine.state.deletes.some((d) => d.table === "posts")).toBe(true);
		expect(result.auditRecorded).toBe(true);
		expect(formatRemovalResult(result)).toContain("Statements that failed");
	});

	it("keeps the tenants row when the sweep failed, so a retry can find it", async () => {
		const engine = fakeDb(seedForTenant());
		const failing: RemovalDatabase = {
			prepare(sql: string) {
				if (/DELETE FROM pages/.test(sql)) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => {
								throw new Error("fk violation");
							},
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const result = await removeTenant({ engine: failing }, target, {
			reason: "link farm",
			dryRun: false,
		});

		// Deleting the root while child rows survive orphans them with nothing to
		// find them by, and leaves no tenant for the retry to resolve.
		expect(result.tenantRowDeleted).toBe(false);
		expect(engine.state.deletes.some((d) => d.table === "tenants")).toBe(false);
		expect(result.failures.find((f) => f.table === "tenants")?.error).toMatch(/kept for a retry/);
	});

	it("records a throwing callback instead of losing the result", async () => {
		const engine = fakeDb(seedForTenant());

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			evictCache: async () => {
				throw new Error("DO unavailable");
			},
			deleteR2: async () => {
				throw new Error("bucket missing");
			},
			notify: async () => {
				throw new Error("zephyr down");
			},
		});

		// The rows were already gone by the time these ran, so a throw must not
		// prevent the verification pass or the outcome record.
		expect(result.failures.map((f) => f.table)).toEqual(
			expect.arrayContaining(["tenant_do", "r2_objects"]),
		);
		expect(result.cacheEvicted).toBe(false);
		expect(result.notified).toBe(false);
		expect(result.auditRecorded).toBe(true);
		expect(formatRemovalResult(result)).toContain("cache eviction failed");
	});

	it("records a failed notification, and does not claim the person was told", async () => {
		const engine = fakeDb(seedForTenant());

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			notify: async () => {
				throw new Error("zephyr down");
			},
		});

		expect(result.notified).toBe(false);
		expect(result.failures.find((f) => f.table === "notification")?.error).toContain("zephyr down");
		expect(formatRemovalResult(result)).toContain("they have not been told");
	});

	it("does not email a removal that is incomplete", async () => {
		// "Your account is gone" is the version of the #1737 mistake the person
		// keeps. If rows survived, nobody gets told it worked.
		const engine = fakeDb(seedForTenant());
		const stubborn: RemovalDatabase = {
			prepare(sql: string) {
				if (/DELETE FROM posts/.test(sql)) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => ({}),
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const notify = vi.fn(async () => {});
		const result = await removeTenant({ engine: stubborn }, target, {
			reason: "link farm",
			dryRun: false,
			notify,
		});

		expect(notify).not.toHaveBeenCalled();
		expect(result.notified).toBe(false);
		expect(result.failures.find((f) => f.table === "notification")?.error).toContain("incomplete");
	});

	it("reports a failed audit write without pretending the removal failed", async () => {
		const engine = fakeDb(seedForTenant());
		const noAudit: RemovalDatabase = {
			prepare(sql: string) {
				if (sql.includes("INSERT INTO audit_log")) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => {
								throw new Error("no such table");
							},
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const result = await removeTenant({ engine: noAudit }, target, {
			reason: "link farm",
			dryRun: false,
		});

		expect(result.auditRecorded).toBe(false);
		expect(result.dryRun).toBe(false);
	});
});

describe("billing (#1745)", () => {
	it("cancels before the first delete, while the rows that find it still exist", async () => {
		// The only cancellation path in the platform looks the subscription up through
		// `platform_billing` → `tenants` → `user_onboarding`. All three are swept here,
		// so "cancel after the delete" is not a late step — it is an impossible one.
		const engine = fakeDb(seedForTenant());
		let deletesBeforeCancel = -1;

		await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			cancelBilling: async () => {
				deletesBeforeCancel = engine.state.deletes.length;
				return { subscriptionId: "sub_123", plan: "seedling", cancelled: true, note: "cancelled" };
			},
		});

		expect(deletesBeforeCancel).toBe(0);
	});

	it("asks about billing on a dry run without cancelling anything", async () => {
		const engine = fakeDb(seedForTenant());
		const cancelBilling = vi.fn(async () => ({
			subscriptionId: "sub_123",
			plan: "seedling",
			cancelled: false,
			note: "would cancel immediately",
		}));

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: true,
			cancelBilling,
		});

		// Called, but told it is a dry run — a plan that omits the one step that
		// costs money is a half-truth.
		expect(cancelBilling).toHaveBeenCalledWith(target, { dryRun: true });
		expect(engine.state.deletes).toHaveLength(0);
		expect(formatRemovalResult(result)).toContain("would cancel immediately");
	});

	it("aborts the removal when the subscription cannot be cancelled", async () => {
		// Being charged for an account we deleted is worse than a failed removal the
		// operator retries. Nothing is deleted, and the CLI is told to say so.
		const engine = fakeDb(seedForTenant());

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			cancelBilling: async () => {
				throw new Error("stripe 500");
			},
		});

		expect(result.aborted).toBe(true);
		expect(engine.state.deletes).toHaveLength(0);
		expect(result.failures.find((f) => f.table === "billing")?.error).toContain("stripe 500");
		// Intent and abort are both recorded; the removal is not left "in progress".
		expect(engine.state.auditInserts).toBe(2);

		const text = formatRemovalResult(result);
		expect(text).toContain("ABORTED");
		expect(text).not.toContain("Removed");
	});

	it("proceeds when there is nothing to cancel", async () => {
		const engine = fakeDb(seedForTenant());

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "link farm",
			dryRun: false,
			cancelBilling: async () => ({ none: true, note: "no subscription on file" }),
		});

		expect(result.aborted).toBe(false);
		expect(result.tenantRowDeleted).toBe(true);
		expect(formatRemovalResult(result)).toContain("no subscription on file");
	});

	it("shouts when the subscription is cancelled and the sweep then fails", async () => {
		// The person is no longer paying and still has a blog. Nobody can fix that by
		// retrying, so it is a failure with instructions rather than a quiet line.
		const engine = fakeDb(seedForTenant());
		const failing: RemovalDatabase = {
			prepare(sql: string) {
				if (/DELETE FROM pages/.test(sql)) {
					return {
						bind: () => ({
							first: async () => null,
							all: async () => ({ results: [] }),
							run: async () => {
								throw new Error("fk violation");
							},
						}),
					};
				}
				return engine.db.prepare(sql);
			},
		};

		const result = await removeTenant({ engine: failing }, target, {
			reason: "link farm",
			dryRun: false,
			cancelBilling: async () => ({ subscriptionId: "sub_123", cancelled: true }),
		});

		expect(
			result.failures.some((f) => f.table === "billing" && /Restore or refund/.test(f.error)),
		).toBe(true);
	});
});

describe("formatting", () => {
	it("prints a plan that shows keep vs delete", async () => {
		const engine = fakeDb(seedForTenant());
		const plan = await planTenantRemoval({ engine: engine.db }, target);
		const text = formatRemovalPlan(plan);

		expect(text).toContain("tianjidu.grove.place");
		expect(text).toContain("delete posts");
		expect(text).toContain("keep  audit_log");
		expect(text).toContain("Not swept: curios");
	});

	it("loudly says so when the cache was not evicted", async () => {
		const engine = fakeDb();
		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "test",
			dryRun: false,
		});
		expect(formatRemovalResult(result)).toContain("NO — the site may still serve");
	});
});

describe("a deleted account stops receiving mail (#1866)", () => {
	/**
	 * The tenant sweep is keyed on the tenant, so it removes this grove's *readers*
	 * and leaves the rows where this person is the reader in someone else's grove.
	 * Those keep the digest cron sending to an address we were asked to forget.
	 */
	function seedWithSubscriptions(): Record<string, string[]> {
		return {
			...seedForTenant(),
			// One reader of this grove, and the owner's own subscription elsewhere.
			subscriptions: ["target_tenant_id=t-1", "email=spam@example.com"],
			subscription_unsubscribe_tokens: ["email=spam@example.com"],
		};
	}

	it("counts them in the plan, so the operator sees them before they go", async () => {
		const engine = fakeDb(seedWithSubscriptions());

		const plan = await planTenantRemoval({ engine: engine.db }, target);
		const mine = plan.tables.filter((entry) => entry.columns.includes("email (as reader)"));

		expect(mine.map((entry) => [entry.table, entry.rows])).toEqual([
			["subscriptions", 1],
			["subscription_unsubscribe_tokens", 1],
		]);
	});

	it("deletes their tokens and subscriptions, not only this grove's readers", async () => {
		const engine = fakeDb(seedWithSubscriptions());

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "account closed",
			dryRun: false,
		});

		expect(engine.state.deletes).toEqual(
			expect.arrayContaining([
				{ table: "subscription_unsubscribe_tokens", column: "email", value: "spam@example.com" },
				{ table: "subscriptions", column: "email", value: "spam@example.com" },
			]),
		);
		// Tokens before the subscriptions they belong to: D1 has foreign keys off,
		// so nothing cascades and the order is what makes it complete.
		const tokenIndex = engine.state.deletes.findIndex(
			(entry) => entry.table === "subscription_unsubscribe_tokens",
		);
		const subIndex = engine.state.deletes.findIndex(
			(entry) => entry.table === "subscriptions" && entry.column === "email",
		);
		expect(tokenIndex).toBeLessThan(subIndex);

		expect(result.leftovers).toEqual([]);
	});

	it("verifies it, so a removal that left mail flowing cannot report success", async () => {
		const engine = fakeDb(seedWithSubscriptions());
		// Simulate the cleanup failing: the delete throws, and the sweep cannot
		// pretend the account is gone.
		engine.state.failDeleteOn = "subscriptions";

		const result = await removeTenant({ engine: engine.db }, target, {
			reason: "account closed",
			dryRun: false,
		});

		expect(result.failures.some((failure) => /subscriber cleanup failed/.test(failure.error))).toBe(
			true,
		);
		expect(result.leftovers.length).toBeGreaterThan(0);
	});
});
