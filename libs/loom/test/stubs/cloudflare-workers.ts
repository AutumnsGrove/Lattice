/**
 * A stand-in for workerd's `cloudflare:workers` module.
 *
 * `LoomDO` extends `DurableObject`, which only exists inside the Workers runtime.
 * The tests here are about the lifecycle — when `initialize()` runs, and what an
 * alarm sees — and none of that needs a real runtime. Aliasing the module in
 * `vitest.config.ts` lets the same source be tested in Node.
 *
 * This is not a place to fake behaviour: if a test starts needing real DO
 * semantics (alarms firing, storage isolation), it belongs in workerd, not here.
 */
export class DurableObject<TEnv = unknown> {
	protected ctx: DurableObjectState;
	protected env: TEnv;

	constructor(ctx: DurableObjectState, env: TEnv) {
		this.ctx = ctx;
		this.env = env;
	}
}
