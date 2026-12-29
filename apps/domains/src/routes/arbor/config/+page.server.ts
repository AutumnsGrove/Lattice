import type { PageServerLoad } from './$types';
import { getActiveConfig } from '#lib/server/db.js';
import { env as cloudflareEnv } from "cloudflare:workers";

export const load: PageServerLoad = async ({ platform }) => {
	if (!cloudflareEnv.DB) {
		return { config: null };
	}

	const config = await getActiveConfig(cloudflareEnv.DB);

	return { config };
};
