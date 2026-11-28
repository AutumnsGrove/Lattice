/// <reference types="@cloudflare/vitest-plugin/types" />

/**
 * Bindings as seen from inside the test pool.
 *
 * `cloudflare:workers`' `env` is typed against the global `Cloudflare.Env`
 * namespace, which knows nothing about this worker's bindings. Pointing it at
 * the same `Env` the worker itself uses means an added binding shows up in the
 * tests without a second list to keep in step.
 *
 * The alias exists because an interface can only extend an identifier.
 */
type ExportWorkerEnv = import("../../src/types").Env;

declare namespace Cloudflare {
	interface Env extends ExportWorkerEnv {}

	/**
	 * What this worker exports, so `exports.default.fetch(...)` is typed. The
	 * harness drives the worker the way a service binding would, so the types
	 * have to know what the entry module actually exports.
	 */
	interface GlobalProps {
		mainModule: typeof import("../../src/index");
	}
}
