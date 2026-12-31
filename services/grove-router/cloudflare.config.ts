import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-router",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
		triggers: [
			triggers.fetch({
				pattern: "*.grove.place/*",
				zone: "grove.place",
			}),
			triggers.scheduled({
				schedule: "* * * * *",
			}),
		],
		env: {
			CDN: bindings.r2({
				name: "grove-cdn",
			}),
			MEDIA: bindings.r2({
				name: "grove-media",
			}),
			SCOUT: bindings.worker({
				worker: "scout",
			}),
			AUTH_API: bindings.worker({
				worker: "groveauth",
			}),
			MYCELIUM: bindings.worker({
				worker: "mycelium",
			}),
			OG: bindings.worker({
				worker: "grove-og",
			}),
			LINK: bindings.worker({
				worker: "grove-link",
			}),
			WARDEN: bindings.worker({
				worker: "grove-warden",
			}),
			BILLING: bindings.worker({
				worker: "grove-billing",
			}),
			CLEARING: bindings.worker({
				worker: "grove-clearing",
			}),
			ASPEN: bindings.worker({
				worker: "grove-aspen",
			}),
			ASPEN_BETA: bindings.worker({
				worker: "grove-aspen-beta",
			}),
		},
	},
});
