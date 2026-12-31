import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-timeline-sync",
		compatibilityDate: "2025-12-01",
		entrypoint: "src/index.ts",
		triggers: [
			triggers.scheduled({
				schedule: "0 9 * * *",
			}),
		],
		env: {
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			CURIO_DB: bindings.d1({
				name: "grove-curios-db",
				id: "b03756ad-30d7-427a-9a1b-ec2f6478fcbd",
			}),
			LUMEN: bindings.worker({
				worker: "grove-lumen",
			}),
			PULSE: bindings.worker({
				worker: "grove-pulse-collector",
			}),
		},
	},
});
