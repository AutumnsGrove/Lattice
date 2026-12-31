/**
 * Starts the server the browser journey drives: Aspen in `vite preview`
 * (adapter-cloudflare 10 runs the built Worker in workerd), plus the Durable
 * Objects worker it binds.
 *
 * Heartwood, Zephyr and Pulse are not needed — demo mode is the session, and the
 * journey reads and writes through Aspen's own bindings. Keeping the stack to
 * two processes is what makes this cheap enough to run on every PR.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const aspen = path.resolve(here, "..");
const repo = path.resolve(aspen, "../..");
const state = path.join(aspen, ".e2e-state");

const secret = process.env.DEMO_MODE_SECRET;
if (!secret) throw new Error("DEMO_MODE_SECRET must be set for the e2e server");

// `vite preview --mode e2e` reads `.dev.vars.e2e`: the demo secret comes from the
// environment for this run only, and an empty Turnstile secret is how the hook is
// told Turnstile is not configured — the state a fresh local checkout starts in.
writeFileSync(
	path.join(aspen, ".dev.vars.e2e"),
	`DEMO_MODE_SECRET=${secret}\nTURNSTILE_SECRET_KEY=\n`,
);

const children = [];

const doWorker = spawn(
	"pnpm",
	["exec", "cf", "dev", "--", "--port", "8791", "--inspector-port", "9231", "--persist-to", state],
	{
		cwd: path.join(repo, "services/durable-objects"),
		stdio: "inherit",
		env: {
			...process.env,
			GROVE_LOCAL_SITE_ORIGIN: "http://localhost:5173/?subdomain={subdomain}",
		},
	},
);
children.push(doWorker);

const app = spawn(
	"pnpm",
	["exec", "vite", "preview", "--port", "5173", "--strictPort", "--mode", "e2e"],
	{
		cwd: aspen,
		stdio: "inherit",
		env: { ...process.env, ASPEN_STATE_DIR: state },
	},
);
children.push(app);

const stop = (signal) => {
	for (const child of children) child.kill(signal);
	process.exit(0);
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
for (const child of children) {
	child.on("exit", (code) => process.exit(code ?? 0));
}
