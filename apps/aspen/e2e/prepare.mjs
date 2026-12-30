/**
 * Prepares the local state the browser journey runs against.
 *
 * Playwright's `webServer` runs this first, so the suite never depends on a
 * human having run `dev-stack.sh`. Migrations and seed data are the real ones —
 * the same files `dev-stack.sh seed blog` applies — written into a dedicated
 * state directory that only the e2e run uses.
 *
 * Idempotent: migrations are tracked in the D1 ledger, and the seed SQL deletes
 * and re-inserts its own rows.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const aspen = path.resolve(here, "..");
const repo = path.resolve(aspen, "../..");
const state = path.join(aspen, ".e2e-state");

// D1 databases are addressed by id under the cf CLI (see cloudflare.config.ts).
const ENGINE_DB_ID = "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68";
const CURIOS_DB_ID = "b03756ad-30d7-427a-9a1b-ec2f6478fcbd";

const SEEDS = [
	"seed-midnight-bloom.sql",
	"add-midnight-bloom-pages.sql",
	"fix-midnight-bloom-content.sql",
	"seed-tenant-002.sql",
	"seed-tenant-003.sql",
	"seed-upload-unsuspend.sql",
	"seed-empty-grove.sql",
];

function run(cmd, args, opts = {}) {
	execFileSync(cmd, args, {
		cwd: repo,
		stdio: "inherit",
		env: { ...process.env, CI: "true" },
		...opts,
	});
}

function cf(args) {
	run("pnpm", ["exec", "cf", ...args]);
}

// The Durable Objects worker needs its local config (a throwaway migration that
// enables SQLite storage). dev-stack generates the same file; on a cold runner
// nothing has, so the shared script is called here too.
console.log("[e2e] writing local durable-objects config");
run("bash", [path.join(repo, "scripts/repo/write-local-do-config.sh")]);

// adapter-cloudflare builds the worker into .cloudflare/output; vite preview
// then serves that output in workerd.
console.log("[e2e] building aspen");
run("pnpm", ["run", "build"], { cwd: aspen });

console.log("[e2e] applying migrations");
cf([
	"d1",
	"migrations",
	"apply",
	ENGINE_DB_ID,
	"--dir",
	"libs/engine/migrations",
	"--local",
	"--persist-to",
	state,
]);
cf([
	"d1",
	"migrations",
	"apply",
	CURIOS_DB_ID,
	"--dir",
	"libs/engine/migrations/curios",
	"--local",
	"--persist-to",
	state,
]);

console.log("[e2e] seeding");
for (const file of SEEDS) {
	const sql = readFileSync(path.join(repo, "scripts/db", file), "utf8");
	// `--sql=` form: a bare `--sql` followed by SQL starting with a comment is
	// mis-parsed by the cf CLI as an unknown flag.
	cf(["d1", "raw", ENGINE_DB_ID, "--local", "--persist-to", state, `--sql=${sql}`]);
}

console.log("[e2e] state ready");
