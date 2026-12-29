/**
 * The built SvelteKit adapter artifact is a build product: it exists after
 * `pnpm build:test` and not before, so `svelte-check` (which runs before any
 * build) cannot resolve the import in `pool-entry.ts` and CI fails on a file
 * that is generated on purpose. adapter-cloudflare 10 writes it under
 * `.cloudflare/output/v1/workers/<name>/bundle/`.
 *
 * A wildcard module declaration covers it in both states. The artifact is not
 * ours to type-check either — following SvelteKit's generated bundle into the
 * type graph produced a hundred unrelated errors.
 */
declare module "*/bundle/index.js" {
	const worker: {
		fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext): Promise<Response>;
	};
	export default worker;
}
