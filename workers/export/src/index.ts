/**
 * Grove Export Worker — entry point
 *
 * Internal only. aspen authenticates the Wanderer and verifies the tenant, then
 * calls this worker over a service binding; there is no public route and
 * `workers_dev = false`.
 *
 *   POST /exports             start an export
 *   GET  /exports/:id         the row, plus the workflow's own status
 *   POST /exports/:id/cancel  terminate and abort the partial upload
 *
 * Export V4: docs/specs/export-v4-workflow-spec.md
 */

import type { Env } from "./types";

export default {
	async fetch(request: Request, _env: Env): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "GET" && url.pathname === "/") {
			return Response.json({ service: "grove-export", ok: true });
		}

		return Response.json({ error: "Not found" }, { status: 404 });
	},
} satisfies ExportedHandler<Env>;
