/**
 * `notify` — the ready email may fail, and must never take the export with it.
 *
 * Two things have broken here, one of them in review:
 *
 * 1. The provider refusing the message was recorded nowhere (#1883). That is what
 *    `notified_at` / `notification_error` exist for.
 * 2. `createZephyrClient` throws when a binding has no key — the very
 *    misconfiguration #1883 is about — and it was constructed *outside* the
 *    `try`. That throw escaped the step, exhausted its retries and failed the
 *    workflow, so `failExport` marked a complete archive broken. Exactly the
 *    failure the comment in `notify` promises cannot happen.
 *
 * These run against the real `Env`, and the second case is the regression test.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applySchema } from "./apply-schema";
import { sendReadyEmail } from "../../src/workflow";
import type { ArchiveResult, Env, ExportParams } from "../../src/types";

beforeAll(async () => {
	await applySchema();
}, 120_000);

/** A complete row, as `finalize` leaves it before the email is attempted. */
async function seedCompleteRow(): Promise<string> {
	const tenantId = crypto.randomUUID();
	const exportId = crypto.randomUUID();
	const now = Math.floor(Date.now() / 1000);

	await env.DB.prepare(
		`INSERT INTO tenants (id, subdomain, display_name, email, plan, created_at)
     VALUES (?, ?, ?, ?, 'seedling', ?)`,
	)
		.bind(tenantId, `n-${tenantId.slice(0, 8)}`, "Notify Test", "owner@example.com", now)
		.run();

	await env.DB.prepare(
		`INSERT INTO storage_exports
       (id, tenant_id, user_email, include_images, delivery_method, status, progress,
        mode, r2_key, file_size_bytes, item_counts, completed_at, created_at, updated_at, expires_at)
     VALUES (?, ?, 'owner@example.com', 1, 'email', 'complete', 100, 'blog', ?, 2048,
             '{"posts":1,"pages":0,"images":0}', ?, ?, ?, ?)`,
	)
		.bind(exportId, tenantId, `tenants/${tenantId}/exports/archive.zip`, now, now, now, now + 3600)
		.run();

	return exportId;
}

function paramsFor(exportId: string, tenantId = "unused"): ExportParams {
	return {
		exportId,
		tenantId,
		userEmail: "owner@example.com",
		username: "notify-test",
		mode: "blog",
		includeImages: true,
		deliveryMethod: "email",
	};
}

const archive: ArchiveResult = {
	r2Key: "unused",
	uploadId: "unused",
	bytes: 2048,
	parts: [],
	itemCounts: { posts: 1, pages: 0, images: 0 },
	skipped: [],
};

async function runNotify(workflowEnv: Env, params: ExportParams): Promise<void> {
	await sendReadyEmail(workflowEnv, params, archive);
}

async function readRow(exportId: string) {
	return await env.DB.prepare(
		`SELECT status, error_message, notified_at, notification_error
       FROM storage_exports WHERE id = ?`,
	)
		.bind(exportId)
		.first<{
			status: string;
			error_message: string | null;
			notified_at: number | null;
			notification_error: string | null;
		}>();
}

describe("notify", () => {
	it("records the missing key instead of failing the export", async () => {
		const exportId = await seedCompleteRow();

		// The production shape of #1883: the binding is deployed, the secret is not.
		// The test config carries a key for the other cases, so this one clears it
		// explicitly rather than relying on the env being empty.
		// Spelled out rather than spread: `env` here is a binding proxy, and the
		// point of this case is that the key is absent, not merely overridden.
		const missingKeyEnv = {
			DB: env.DB,
			IMAGES: env.IMAGES,
			EXPORTS_BUCKET: env.EXPORTS_BUCKET,
			ZEPHYR: { fetch: async () => new Response("{}") },
		} as unknown as Env;

		await expect(runNotify(missingKeyEnv, paramsFor(exportId))).resolves.toBeUndefined();

		const row = await readRow(exportId);

		expect(row?.status).toBe("complete");
		expect(row?.error_message).toBeNull();
		expect(row?.notified_at).toBeNull();
		expect(row?.notification_error).toContain("ZEPHYR_API_KEY is not set");
	});

	it("records a sent email as a timestamp, not an error", async () => {
		const exportId = await seedCompleteRow();

		// A binding that answers as Zephyr does on success.
		const workingEnv = {
			...env,
			ZEPHYR_API_KEY: "a-key-this-worker-would-never-have",
			ZEPHYR: {
				fetch: async () =>
					new Response(JSON.stringify({ success: true, messageId: "m1" }), { status: 200 }),
			},
		} as unknown as Env;

		await expect(runNotify(workingEnv, paramsFor(exportId))).resolves.toBeUndefined();

		const row = await readRow(exportId);

		expect(row?.status).toBe("complete");
		expect(row?.notification_error).toBeNull();
		expect(row?.notified_at).toBeGreaterThan(0);
	});

	it("records the provider's own refusal", async () => {
		const exportId = await seedCompleteRow();

		const refusingEnv = {
			...env,
			ZEPHYR_API_KEY: "a-key-this-worker-would-never-have",
			ZEPHYR: {
				fetch: async () =>
					new Response(
						JSON.stringify({
							success: false,
							errorCode: "INVALID_API_KEY",
							errorMessage: "sha256 did not match",
						}),
						{ status: 401 },
					),
			},
		} as unknown as Env;

		await expect(runNotify(refusingEnv, paramsFor(exportId))).resolves.toBeUndefined();

		const row = await readRow(exportId);

		expect(row?.status).toBe("complete");
		expect(row?.notified_at).toBeNull();
		expect(row?.notification_error).toContain("sha256 did not match");
	});

	it("does nothing at all when the download was asked for instead", async () => {
		const exportId = await seedCompleteRow();

		await runNotify(env as unknown as Env, {
			...paramsFor(exportId),
			deliveryMethod: "download",
		});

		const row = await readRow(exportId);

		expect(row?.notified_at).toBeNull();
		expect(row?.notification_error).toBeNull();
	});
});
