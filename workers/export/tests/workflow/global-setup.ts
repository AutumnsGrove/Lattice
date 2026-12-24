import { readD1Migrations } from "@cloudflare/vitest-plugin";
import path from "node:path";
import type { TestProject } from "vitest/node";

/**
 * Reads migrations in Node, where `fs` exists, so the in-workerd setup file can
 * apply them with `applyD1Migrations`.
 *
 * The real engine migrations, not a private fixture: a test that runs against
 * its own schema proves the fixture works, and this feature's whole problem was
 * a schema/database disagreement.
 */
export default async function setup(project: TestProject) {
	const repo = path.resolve(__dirname, "../../../..");

	project.provide(
		"engineMigrations",
		await readD1Migrations({
			projectPath: path.join(repo, "libs/engine/migrations"),
			migrationsDir: ".",
			migrationsPattern: "*.sql",
		}),
	);
}

declare module "vitest" {
	export interface ProvidedContext {
		engineMigrations: { name: string; queries: string[] }[];
	}
}
