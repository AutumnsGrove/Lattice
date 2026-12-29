import type { PageServerLoad } from './$types';
import { listSearchJobs } from '#lib/server/db.js';
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: PageServerLoad = async ({ platform }) => {
	if (!cloudflareEnv.DB) {
		return { jobs: [] };
	}

	const { jobs } = await listSearchJobs(cloudflareEnv.DB, { limit: 10 });

	return { jobs };
};
