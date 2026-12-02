/**
 * `recordNotification` — the row remembers whether the ready email went out.
 *
 * `notify` is deliberately non-fatal: an archive that exists is finished whether
 * or not a mail server cooperates. What it must not be is silent (#1883) — a row
 * that cannot tell "emailed" from "401'd" is how a Wanderer waited for an email
 * that was never sent.
 *
 * No D1 here: the writer's contract is a prepared statement with the right binds,
 * and a recording of what it was asked to write is the whole assertion.
 */

import { describe, it, expect, vi } from "vitest";
import { recordNotification } from "../../src/rows";

interface Captured {
	sql: string;
	binds: unknown[];
}

function fakeDb(options: { throws?: boolean } = {}) {
	const captured: Captured[] = [];

	const db = {
		prepare(sql: string) {
			return {
				bind(...binds: unknown[]) {
					return {
						async run() {
							captured.push({ sql, binds });
							if (options.throws) throw new Error("D1_ERROR: no such column");
							return { meta: { changes: 1 } };
						},
					};
				},
			};
		},
	};

	return { db: db as unknown as D1Database, captured };
}

describe("recordNotification", () => {
	it("records a sent email with a timestamp and no error", async () => {
		const { db, captured } = fakeDb();

		await recordNotification(db, "export-1", { sentAt: 1_800_000_000 });

		expect(captured).toHaveLength(1);
		expect(captured[0].sql).toContain("notified_at = ?");
		// sentAt, error (null), updated_at, id
		expect(captured[0].binds[0]).toBe(1_800_000_000);
		expect(captured[0].binds[1]).toBeNull();
		expect(captured[0].binds[3]).toBe("export-1");
	});

	it("records a failed email with a reason and no timestamp", async () => {
		const { db, captured } = fakeDb();

		await recordNotification(db, "export-2", { error: "The email provider refused it: 401" });

		expect(captured[0].binds[0]).toBeNull();
		expect(captured[0].binds[1]).toBe("The email provider refused it: 401");
		expect(captured[0].binds[3]).toBe("export-2");
	});

	it("caps a long reason so one provider message cannot fill the column", async () => {
		const { db, captured } = fakeDb();

		await recordNotification(db, "export-3", { error: "x".repeat(2_000) });

		expect((captured[0].binds[1] as string).length).toBe(500);
	});

	it("never throws, even when the write fails", async () => {
		const { db } = fakeDb({ throws: true });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(
			recordNotification(db, "export-4", { error: "provider said no" }),
		).resolves.toBeUndefined();

		warn.mockRestore();
	});
});
