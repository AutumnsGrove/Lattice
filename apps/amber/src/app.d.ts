// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces

declare global {
	// `cloudflare:workers` exports `env: Cloudflare.Env`; adapter-cloudflare 10
	// no longer populates event.platform, so server code reads that instead.
	namespace Cloudflare {
		interface Env extends NonNullable<App.Platform["env"]> {}
	}
	namespace App {
		interface Error {
			message: string;
			code?: string;
		}
		interface Locals {
			user: {
				id: string;
				email: string;
				tier: "wanderer" | "seedling" | "sapling" | "oak" | "evergreen";
			} | null;
		}
		interface PageData {
			user?: App.Locals["user"];
		}
		interface Platform {
			env: {
				[key: string]: unknown;
				DB: D1Database;
				R2_BUCKET: R2Bucket;
			};
			context: ExecutionContext;
			caches: CacheStorage;
		}
	}
}

export {};
