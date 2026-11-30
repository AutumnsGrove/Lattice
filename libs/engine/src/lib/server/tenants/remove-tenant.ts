/**
 * removeTenant — one removal capability, owned by the engine
 *
 * Removing nine spam tenants by hand on 2026-11-16 took 61 statements against
 * engine, 44 against curios, 14 against groveauth, and a 96-table scan to find
 * out where the rows were. Under time pressure, with a spammer still publishing.
 * That is the exact situation where a wrong WHERE clause does real damage.
 *
 * This is the replacement. It reads `TENANT_TABLE_REGISTRY`, defaults to a dry
 * run, records what it is about to destroy *before* destroying it, verifies
 * afterwards that nothing survived, and keeps the audit trail.
 *
 * Deliberately **not** automatic about the parts that reach outside a database:
 * R2 objects, the auth identity, the email, the DO eviction, and billing are
 * passed in as callbacks. The engine should not know about a bucket binding, a
 * mail gateway, or a payment provider, and a caller that cannot do those things
 * should be aware it skipped them.
 *
 * Billing is the one callback that runs *before* the sweep rather than after
 * (#1745). The platform's only cancellation path finds the provider subscription
 * through `platform_billing` — the rows this function exists to delete — so
 * cancelling afterwards is impossible, not merely untidy.
 *
 * @see docs/security/incident-response-runbook.md — the runbook that calls this
 */

import type { TenantDatabase, TenantTable } from "./tenant-tables";
import { TENANT_ROOT, TENANT_TABLE_REGISTRY, registryByDatabase } from "./tenant-tables";
import { normalizeEmail } from "../../utils/user.js";

/**
 * Statements that remove the person's own subscriptions, in every grove.
 *
 * A tenant_id sweep cannot reach these: they are rows the person is the *reader*
 * on, in someone else's grove. Leaving them behind means mail keeps arriving at
 * an address we were asked to forget (#1866).
 *
 * Tokens first — they are found by subscription id, and D1 has foreign keys off,
 * so the `ON DELETE CASCADE` in migration 106 never runs.
 *
 * Matched on email because that is what every subscription row carries;
 * `user_id` is a groveauth id a removal target does not have.
 */
const SUBSCRIBER_CLEANUP = [
	`DELETE FROM subscription_unsubscribe_tokens
	 WHERE subscription_id IN (SELECT id FROM subscriptions WHERE LOWER(email) = ?)`,
	`DELETE FROM subscriptions WHERE LOWER(email) = ?`,
] as const;

// ============================================================================
// Types
// ============================================================================

/** Minimal DB shape — matches D1Database and GroveDatabase. */
export interface RemovalDatabase {
	prepare(sql: string): {
		bind(...params: unknown[]): {
			first<T = Record<string, unknown>>(): Promise<T | null>;
			all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
			run(): Promise<unknown>;
		};
	};
}

export interface RemovalDatabases {
	engine: RemovalDatabase;
	curios?: RemovalDatabase;
	observability?: RemovalDatabase;
}

export interface TenantRemovalTarget {
	/** Tenant UUID — `tenants.id`. */
	tenantId: string;
	/** Subdomain, needed for the DO eviction callback and the email. */
	subdomain: string;
	/** Owner address, for the notification. */
	email?: string | null;
}

export interface RemovedTableCount {
	database: TenantDatabase;
	table: string;
	columns: readonly string[];
	rows: number;
	/** True when the rows are counted but kept (the audit trail). */
	retained?: boolean;
}

/**
 * What the billing step did, or would do.
 *
 * Filled by the caller, because only the caller knows the provider. `removeTenant`
 * only asks the question and puts the answer in the plan, the result and the audit
 * row — a removal that takes money should never be silent about it.
 */
export interface BillingCancellation {
	/** Nothing to cancel (no subscription on file, or already cancelled). */
	none?: boolean;
	/** Provider subscription id, for the audit trail and the dry-run line. */
	subscriptionId?: string | null;
	/** The plan being cancelled, if known. */
	plan?: string | null;
	/** True only when the provider actually cancelled something. */
	cancelled?: boolean;
	/** One line of plain English for the plan and the result. */
	note?: string;
}

export interface TenantRemovalPlan {
	target: TenantRemovalTarget;
	dryRun: boolean;
	/** What the billing step found (dry run) or did (real run), once it has run. */
	billing?: BillingCancellation | null;
	tables: RemovedTableCount[];
	/** Rows that will be (or were) deleted, excluding retained tables. */
	totalRows: number;
	/** Registries whose database binding was not supplied — nothing was swept there. */
	skippedDatabases: TenantDatabase[];
}

export interface RemoveTenantOptions {
	/** Why. Recorded in audit_log; required for a real removal. */
	reason: string;
	/** Who. `gw`, an operator email, or `arbor`. */
	actor?: string;
	/** Count rows and write nothing. Default **true** — you have to ask to destroy. */
	dryRun?: boolean;
	/** Remove the R2 objects under the tenant prefix. */
	deleteR2?: (tenant: TenantRemovalTarget) => Promise<number>;
	/** Evict the TenantDO, or the deleted site keeps serving (#1677). */
	evictCache?: (tenant: TenantRemovalTarget) => Promise<void>;
	/** Delete the Better Auth identity in groveauth. */
	deleteIdentity?: (tenant: TenantRemovalTarget) => Promise<number>;
	/** Email the account holder. */
	notify?: (tenant: TenantRemovalTarget, plan: TenantRemovalPlan) => Promise<void>;
	/**
	 * Cancel the subscription. Runs **before** the sweep, and a throw aborts the
	 * removal with nothing deleted (#1745): being charged for an account we
	 * deleted is worse than a failed removal the operator retries.
	 *
	 * Also called during a dry run, with `dryRun: true`, so the plan can say what
	 * *would* be cancelled — from the same code that would cancel it.
	 */
	cancelBilling?: (
		tenant: TenantRemovalTarget,
		context: { dryRun: boolean },
	) => Promise<BillingCancellation>;
}

export interface RemovalFailure {
	database: TenantDatabase;
	table: string;
	error: string;
}

export interface TenantRemovalResult {
	plan: TenantRemovalPlan;
	/** True when nothing was written. */
	dryRun: boolean;
	/** True when the billing step failed and the removal stopped before deleting anything. */
	aborted: boolean;
	/** What the billing step found or did. */
	billing: BillingCancellation | null;
	r2ObjectsDeleted: number;
	identitiesDeleted: number;
	cacheEvicted: boolean;
	notified: boolean;
	/** Rows still present after the sweep. Must be empty for a successful removal. */
	leftovers: RemovedTableCount[];
	/** Statements that threw. A sweep with failures is not a removal. */
	failures: RemovalFailure[];
	/** True when the `tenants` row itself was deleted — without it the subdomain stays claimed. */
	tenantRowDeleted: boolean;
	/** Two rows: `tenant_remove_started` before the sweep, `tenant_remove` after. */
	auditRecorded: boolean;
}

// ============================================================================
// Planning
// ============================================================================

/**
 * Work out what a removal would touch, without touching it.
 *
 * Every table in the registry is counted, including ones that have never held a
 * row — that is the point. A clean sweep is *showing* zero, not assuming zero.
 */
export async function planTenantRemoval(
	dbs: RemovalDatabases,
	target: TenantRemovalTarget,
): Promise<TenantRemovalPlan> {
	const grouped = registryByDatabase();
	const tables: RemovedTableCount[] = [];
	const skippedDatabases: TenantDatabase[] = [];

	for (const database of Object.keys(grouped) as TenantDatabase[]) {
		const db = dbs[database];
		if (!db) {
			if (grouped[database].length > 0) skippedDatabases.push(database);
			continue;
		}

		for (const entry of grouped[database]) {
			const rows = await countTenantRows(db, entry, target.tenantId);
			tables.push({
				database,
				table: entry.table,
				columns: entry.columns,
				rows,
				...(entry.retain ? { retained: true } : {}),
			});
		}
	}

	// The tenant row is keyed on `id`, so a tenant_id sweep cannot reach it — and
	// leaving it behind leaves the subdomain claimed.
	if (dbs.engine) {
		const row = await dbs.engine
			.prepare(`SELECT count(*) AS n FROM ${TENANT_ROOT.table} WHERE ${TENANT_ROOT.column} = ?`)
			.bind(target.tenantId)
			.first<{ n: number }>();
		tables.push({
			database: TENANT_ROOT.database,
			table: TENANT_ROOT.table,
			columns: [TENANT_ROOT.column],
			rows: Number(row?.n ?? 0),
		});
	}

	// The person's own subscriptions, in every grove. Counted here so the leftover
	// check below verifies them: a removal that cannot show zero is not a removal.
	if (dbs.engine && target.email) {
		const email = normalizeEmail(target.email);
		const [subs, tokens] = await Promise.all([
			dbs.engine
				.prepare(`SELECT count(*) AS n FROM subscriptions WHERE LOWER(email) = ?`)
				.bind(email)
				.first<{ n: number }>(),
			dbs.engine
				.prepare(
					`SELECT count(*) AS n FROM subscription_unsubscribe_tokens
					 WHERE subscription_id IN (SELECT id FROM subscriptions WHERE LOWER(email) = ?)`,
				)
				.bind(email)
				.first<{ n: number }>(),
		]);

		tables.push({
			database: "engine",
			table: "subscriptions",
			columns: ["email (as reader)"],
			rows: Number(subs?.n ?? 0),
		});
		tables.push({
			database: "engine",
			table: "subscription_unsubscribe_tokens",
			columns: ["email (as reader)"],
			rows: Number(tokens?.n ?? 0),
		});
	}

	return {
		target,
		dryRun: true,
		tables,
		totalRows: tables.filter((t) => !t.retained).reduce((sum, t) => sum + t.rows, 0),
		skippedDatabases,
	};
}

async function countTenantRows(
	db: RemovalDatabase,
	entry: TenantTable,
	tenantId: string,
): Promise<number> {
	let total = 0;
	for (const column of entry.columns) {
		// `column` and `table` come from the static registry, never a caller — an
		// identifier cannot be bound, so this is the only safe way to build it.
		const row = await db
			.prepare(`SELECT count(*) AS n FROM ${entry.table} WHERE ${column} = ?`)
			.bind(tenantId)
			.first<{ n: number }>();
		total += Number(row?.n ?? 0);
	}
	return total;
}

// ============================================================================
// Removal
// ============================================================================

/**
 * Remove a tenant.
 *
 * Refuses to run without a reason, refuses to run outside a dry run unless asked,
 * records the intent before it deletes anything, and afterwards re-counts every
 * table and reports anything still there rather than declaring success.
 */
export async function removeTenant(
	dbs: RemovalDatabases,
	target: TenantRemovalTarget,
	options: RemoveTenantOptions,
): Promise<TenantRemovalResult> {
	if (!options.reason?.trim()) {
		throw new Error("removeTenant requires a reason — it is the audit trail");
	}

	const dryRun = options.dryRun ?? true;
	const plan = await planTenantRemoval(dbs, target);

	if (dryRun) {
		// A dry run asks the billing question too. A plan that omits the one step
		// that costs money is a half-truth, and `gw tenant delete` prints this plan
		// as the whole story of what a removal would do.
		if (options.cancelBilling) {
			try {
				plan.billing = await options.cancelBilling(target, { dryRun: true });
			} catch (err) {
				plan.billing = {
					note: `could not check billing: ${err instanceof Error ? err.message : String(err)}`,
				};
			}
		}

		return {
			plan,
			dryRun: true,
			aborted: false,
			billing: plan.billing ?? null,
			r2ObjectsDeleted: 0,
			identitiesDeleted: 0,
			cacheEvicted: false,
			notified: false,
			leftovers: [],
			failures: [],
			tenantRowDeleted: false,
			auditRecorded: false,
		};
	}

	const grouped = registryByDatabase();
	const failures: RemovalFailure[] = [];

	// 0. Record the intent BEFORE the sweep. If a delete throws halfway through,
	//    the record of what was attempted has to survive — otherwise the only
	//    trace of a half-removed tenant is a half-removed tenant.
	const startedRecorded = await recordRemoval(dbs, target, options, {
		action: "tenant_remove_started",
		plan,
		leftovers: [],
		failures: [],
		r2ObjectsDeleted: 0,
		identitiesDeleted: 0,
		cacheEvicted: false,
		tenantRowDeleted: false,
	});

	// 0b. Cancel the subscription, while the rows that locate it still exist.
	//     This is the only step that runs *before* the sweep, because it is the
	//     only one the sweep destroys the inputs for (#1745). A throw here aborts:
	//     nothing has been deleted, so a retry costs an operator a command rather
	//     than a Wanderer a month's charge for a blog that no longer exists.
	let billing: BillingCancellation | null = null;
	let aborted = false;
	if (options.cancelBilling) {
		try {
			billing = await options.cancelBilling(target, { dryRun: false });
		} catch (err) {
			failures.push({
				database: "engine",
				table: "billing",
				error: `cancellation failed — nothing was deleted: ${
					err instanceof Error ? err.message : String(err)
				}`,
			});
			aborted = true;
		}
	}

	if (aborted) {
		// Nothing was swept, so the intent record is the whole story. Say so with a
		// second row rather than leaving `tenant_remove_started` as the last word on
		// a removal that never happened.
		plan.billing = billing;
		const auditRecorded = await recordRemoval(dbs, target, options, {
			action: "tenant_remove_aborted",
			plan,
			leftovers: [],
			failures,
			r2ObjectsDeleted: 0,
			identitiesDeleted: 0,
			cacheEvicted: false,
			tenantRowDeleted: false,
			billing,
		});

		return {
			plan,
			dryRun: false,
			aborted: true,
			billing,
			r2ObjectsDeleted: 0,
			identitiesDeleted: 0,
			cacheEvicted: false,
			notified: false,
			leftovers: [],
			failures,
			tenantRowDeleted: false,
			auditRecorded: startedRecorded && auditRecorded,
		};
	}

	plan.billing = billing;

	// 0c. The person's own subscriptions, before the sweep. The sweep is keyed on
	//     the tenant, so it removes this grove's *readers* and would leave the rows
	//     where this person is the reader somewhere else (#1866).
	if (dbs.engine && target.email) {
		const email = normalizeEmail(target.email);
		for (const statement of SUBSCRIBER_CLEANUP) {
			try {
				await dbs.engine.prepare(statement).bind(email).run();
			} catch (err) {
				failures.push({
					database: "engine",
					table: "subscriptions",
					error: `subscriber cleanup failed: ${err instanceof Error ? err.message : String(err)}`,
				});
			}
		}
	}

	// 1. Sweep the tenant's rows: curios and observability first (their rows
	//    reference a tenant that still exists), then engine, which the registry
	//    orders children-before-parents.
	for (const database of ["curios", "observability", "engine"] as TenantDatabase[]) {
		const db = dbs[database];
		if (!db) continue;

		for (const entry of grouped[database]) {
			if (entry.retain) continue;
			for (const column of entry.columns) {
				try {
					await db
						.prepare(`DELETE FROM ${entry.table} WHERE ${column} = ?`)
						.bind(target.tenantId)
						.run();
				} catch (err) {
					// Keep sweeping: one constraint should not strand the rest of the
					// tenant's data. The failure is reported, and re-counted below.
					failures.push({
						database,
						table: entry.table,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
		}
	}

	// 2. The tenant row, last. Without this the subdomain stays claimed and the
	//    sweep looks clean while the tenant still exists.
	//
	//    But only when the sweep actually succeeded: deleting the root while child
	//    rows survived would orphan them with nothing to find them by, and the next
	//    attempt would have no tenant to resolve.
	let tenantRowDeleted = false;
	if (dbs.engine && failures.length > 0) {
		failures.push({
			database: "engine",
			table: TENANT_ROOT.table,
			error: `not deleted — ${failures.length} earlier statement(s) failed, so the tenant is kept for a retry`,
		});
	} else if (dbs.engine) {
		try {
			await dbs.engine
				.prepare(`DELETE FROM ${TENANT_ROOT.table} WHERE ${TENANT_ROOT.column} = ?`)
				.bind(target.tenantId)
				.run();
			tenantRowDeleted = true;
		} catch (err) {
			failures.push({
				database: "engine",
				table: TENANT_ROOT.table,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	// 3. Outside-the-database work, in the order the runbook uses: take it off the
	//    web, then the identity, then the files, then tell the person.
	// Each of these already runs after the rows are gone, so a throw must not
	// prevent the verification pass, the outcome record, or the notification.
	// One failed side-effect is a line in `failures`, not a lost result object.
	//
	// Captured before the side-effects push their own failures: "did the rows go?"
	// and "did the cache flush?" are different questions, and only the first one
	// decides whether the login may be deleted.
	const sweepFailed = failures.length > 0;

	// Cancelled and still online: the person is paying for nothing, and cannot be
	// un-charged by retrying. This is the one outcome that needs a human tonight,
	// so it is a failure with instructions rather than a quiet line in `billing`.
	if (billing?.cancelled && sweepFailed) {
		failures.push({
			database: "engine",
			table: "billing",
			error:
				"subscription was cancelled but the sweep failed — the account still exists and is no longer paying. Restore or refund it by hand.",
		});
	}

	let cacheEvicted = false;
	if (options.evictCache) {
		try {
			await options.evictCache(target);
			cacheEvicted = true;
		} catch (err) {
			failures.push({
				database: "engine",
				table: "tenant_do",
				error: `cache eviction failed: ${err instanceof Error ? err.message : String(err)}`,
			});
		}
	}

	let identitiesDeleted = 0;
	if (options.deleteIdentity) {
		// The identity is the login. If the sweep failed, the tenants row was kept
		// so a retry can find it — and deleting the login now would lock the person
		// out of a blog that still exists while the retry is pending. The blog goes
		// first, or neither does.
		//
		// `sweepFailed`, not `failures.length`, because a failed cache eviction is
		// not a reason to keep the login — the rows are gone and the blog is not
		// coming back. It would also report the wrong reason.
		if (!tenantRowDeleted || sweepFailed) {
			failures.push({
				database: "engine",
				table: "groveauth_identity",
				error:
					"not deleted — the tenant sweep failed, and removing the login would lock the person out of a blog that still exists",
			});
		} else {
			try {
				identitiesDeleted = await options.deleteIdentity(target);
			} catch (err) {
				failures.push({
					database: "engine",
					table: "groveauth_identity",
					error: `identity deletion failed: ${err instanceof Error ? err.message : String(err)}`,
				});
			}
		}
	}

	let r2ObjectsDeleted = 0;
	if (options.deleteR2) {
		try {
			r2ObjectsDeleted = await options.deleteR2(target);
		} catch (err) {
			failures.push({
				database: "engine",
				table: "r2_objects",
				error: `R2 deletion failed: ${err instanceof Error ? err.message : String(err)}`,
			});
		}
	}

	// 4. Verify. A removal that cannot show zero is not a removal.
	const leftovers = (await planTenantRemoval(dbs, target)).tables.filter(
		(t) => t.rows > 0 && !t.retained,
	);

	// 5. Record the outcome. Written after the sweep so it is not swept itself.
	const auditRecorded = await recordRemoval(dbs, target, options, {
		action: "tenant_remove",
		plan,
		leftovers,
		failures,
		r2ObjectsDeleted,
		identitiesDeleted,
		cacheEvicted,
		tenantRowDeleted,
		billing,
	});

	let notified = false;
	if (options.notify) {
		// Telling somebody their account is gone while rows remain is the #1737
		// mistake in a different medium: the CLI stopped claiming success, and an
		// email claiming it would be worse — it is the version the person keeps.
		if (leftovers.length > 0 || failures.length > 0) {
			failures.push({
				database: "engine",
				table: "notification",
				error:
					"not sent — the removal is incomplete, and telling the account holder it worked would be false",
			});
		} else {
			try {
				await options.notify(target, plan);
				notified = true;
			} catch (err) {
				// A swallowed failure here used to be a console line and nothing else,
				// so the result said `notified: false` with no reason attached.
				const detail = err instanceof Error ? err.message : String(err);
				failures.push({
					database: "engine",
					table: "notification",
					error: `notification failed: ${detail}`,
				});
			}
		}
	}

	return {
		plan,
		dryRun: false,
		aborted: false,
		billing,
		r2ObjectsDeleted,
		identitiesDeleted,
		cacheEvicted,
		notified,
		leftovers,
		failures,
		tenantRowDeleted,
		auditRecorded: startedRecorded && auditRecorded,
	};
}

/**
 * Write a removal record.
 *
 * Counts, never content: "we deleted 14 posts" explains a removal later without
 * turning the audit table into a copy of everything we just agreed to destroy.
 */
async function recordRemoval(
	dbs: RemovalDatabases,
	target: TenantRemovalTarget,
	options: RemoveTenantOptions,
	result: {
		action: "tenant_remove_started" | "tenant_remove" | "tenant_remove_aborted";
		plan: TenantRemovalPlan;
		leftovers: RemovedTableCount[];
		failures: RemovalFailure[];
		r2ObjectsDeleted: number;
		identitiesDeleted: number;
		cacheEvicted: boolean;
		tenantRowDeleted: boolean;
		/** Who was paying, and whether that stopped. */
		billing?: BillingCancellation | null;
	},
): Promise<boolean> {
	const db = dbs.engine;
	if (!db) return false;

	const details = JSON.stringify({
		action: result.action,
		reason: options.reason,
		actor: options.actor ?? "unknown",
		subdomain: target.subdomain,
		counts: result.plan.tables
			.filter((t) => t.rows > 0)
			.map((t) => ({ db: t.database, table: t.table, rows: t.rows })),
		r2ObjectsDeleted: result.r2ObjectsDeleted,
		identitiesDeleted: result.identitiesDeleted,
		cacheEvicted: result.cacheEvicted,
		tenantRowDeleted: result.tenantRowDeleted,
		billing: result.billing ?? null,
		leftovers: result.leftovers.map((t) => `${t.database}.${t.table}=${t.rows}`),
		failures: result.failures.map((f) => `${f.database}.${f.table}: ${f.error}`),
	});

	try {
		await db
			.prepare(
				`INSERT INTO audit_log (id, tenant_id, category, action, details, user_email, created_at)
				 VALUES (lower(hex(randomblob(16))), ?, 'admin', ?, ?, ?, unixepoch())`,
			)
			.bind(target.tenantId, result.action, details, options.actor ?? "gw")
			.run();
		return true;
	} catch (err) {
		// Not fatal: the removal happened, and throwing here would make the caller
		// think it did not. This is loud in logs.
		console.error(`[removeTenant] Could not write ${result.action} audit entry:`, err);
		return false;
	}
}

// ============================================================================
// Reporting
// ============================================================================

/** Human-readable plan — what a dry run prints. */
export function formatRemovalPlan(plan: TenantRemovalPlan): string {
	const lines: string[] = [];
	const host = `${plan.target.subdomain}.grove.place`;

	lines.push(`Tenant ${plan.target.tenantId} (${host})`);
	if (plan.skippedDatabases.length > 0) {
		lines.push(
			`\u26a0 Not swept: ${plan.skippedDatabases.join(", ")} — no database binding supplied`,
		);
	}
	if (plan.billing) lines.push(formatBilling(plan.billing));
	lines.push("");

	for (const database of ["engine", "curios", "observability"] as TenantDatabase[]) {
		const rows = plan.tables.filter((t) => t.database === database && t.rows > 0);
		if (rows.length === 0) {
			lines.push(`${database}: nothing to remove`);
			continue;
		}
		lines.push(`${database}:`);
		for (const row of rows) {
			lines.push(
				`  ${row.retained ? "keep " : "delete"} ${row.table} (${row.columns.join(", ")}): ${row.rows}`,
			);
		}
	}

	lines.push("");
	lines.push(`${plan.totalRows} rows would be removed.`);
	return lines.join("\n");
}

/** One line about the money, shared by the plan and the result. */
function formatBilling(billing: BillingCancellation): string {
	if (billing.none) return `Billing: ${billing.note ?? "nothing to cancel"}`;
	const which = `${billing.subscriptionId ?? "subscription"}${
		billing.plan ? ` (${billing.plan})` : ""
	}`;
	return `Billing: ${billing.note ?? "cancelled"} — ${which}`;
}

/** Human-readable result of a real removal. */
export function formatRemovalResult(result: TenantRemovalResult): string {
	// A removal that stopped at the billing step deleted nothing, so it must not
	// print "Removed" — the CLI's whole job here is not claiming what didn't happen.
	if (result.aborted) {
		const lines = [
			`ABORTED — ${result.plan.target.subdomain}.grove.place was not removed. Nothing was deleted.`,
		];
		if (result.billing) lines.push(formatBilling(result.billing));
		lines.push("");
		lines.push("\u26a0 Statements that failed — the removal stopped at the first one:");
		for (const failure of result.failures) {
			lines.push(`  ${failure.database}.${failure.table}: ${failure.error}`);
		}
		lines.push(`Audit recorded: ${result.auditRecorded ? "yes" : "NO"}`);
		return lines.join("\n");
	}

	// A dry run prints the same shape, so it must not claim anything happened.
	const lines: string[] = [
		result.dryRun
			? `Would remove ${result.plan.target.subdomain}.grove.place — ${result.plan.totalRows} rows`
			: `Removed ${result.plan.target.subdomain}.grove.place — ${result.plan.totalRows} rows`,
	];

	if (result.billing) lines.push(formatBilling(result.billing));
	if (result.identitiesDeleted > 0) lines.push(`Identity: ${result.identitiesDeleted} rows`);
	if (result.r2ObjectsDeleted > 0) lines.push(`R2 objects: ${result.r2ObjectsDeleted}`);

	lines.push(
		`Tenant row deleted: ${result.tenantRowDeleted ? "yes" : "NO — subdomain still claimed"}`,
	);
	lines.push(`Cache evicted: ${result.cacheEvicted ? "yes" : "NO — the site may still serve"}`);
	lines.push(
		`Account holder notified: ${result.notified ? "yes" : "no — they have not been told"}`,
	);
	lines.push(`Audit recorded: ${result.auditRecorded ? "yes" : "NO"}`);

	if (result.failures.length > 0) {
		lines.push("");
		lines.push("\u26a0 Statements that failed — the sweep continued past them:");
		for (const failure of result.failures) {
			lines.push(`  ${failure.database}.${failure.table}: ${failure.error}`);
		}
	}

	if (result.leftovers.length > 0) {
		lines.push("");
		lines.push("\u26a0 Leftovers — this removal is incomplete:");
		for (const row of result.leftovers) {
			lines.push(`  ${row.database}.${row.table}: ${row.rows}`);
		}
	}

	return lines.join("\n");
}

/** Every table the registry knows about, for a caller that wants to print it. */
export function registrySummary(): string {
	return TENANT_TABLE_REGISTRY.map(
		(entry) => `${entry.database}.${entry.table} (${entry.columns.join(", ")})`,
	).join("\n");
}
