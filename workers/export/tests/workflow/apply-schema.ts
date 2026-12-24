import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { inject } from "vitest";

/**
 * Applies the engine migrations to the in-pool D1, once per test file.
 *
 * Called from each suite's `beforeAll` rather than a global setup file so the
 * cost is only paid by the files that touch the database.
 */
export async function applySchema(): Promise<void> {
	await applyD1Migrations(env.DB, inject("engineMigrations"));
}
