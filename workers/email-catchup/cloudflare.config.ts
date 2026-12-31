import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-email-catchup",
		compatibilityDate: "2025-12-01",
		entrypoint: "worker.ts",
		triggers: [
			triggers.scheduled({
				schedule: "0 10 * * SUN",
			}),
		],
		env: {
			EMAIL_RENDER_URL: bindings.text("https://grove-email-render.m7jv4v7npb.workers.dev"),
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			EMAIL_RENDER: bindings.worker({
				worker: "grove-email-render",
			}),
		},
	},
});
