import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-subscription-digest",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/worker.ts",
		triggers: [
			triggers.fetch({
				pattern: "email.grove.place/*",
				zone: "grove.place",
			}),
			triggers.scheduled({
				schedule: "0 * * * *",
			}),
		],
		env: {
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			UNSUBSCRIBE_PAGE_URL: bindings.text("https://grove.place/unsubscribe/grove"),
			UNSUBSCRIBE_ONE_CLICK_URL: bindings.text("https://email.grove.place/unsubscribe"),
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			ZEPHYR: bindings.worker({
				worker: "grove-zephyr",
			}),
			PULSE: bindings.worker({
				worker: "grove-pulse-collector",
			}),
		},
	},
});
