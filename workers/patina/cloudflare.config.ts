import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-backups",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		triggers: [
			triggers.scheduled({
				schedule: "0 3 * * *",
			}),
			triggers.scheduled({
				schedule: "0 4 * * SUN",
			}),
		],
		env: {
			RETENTION_WEEKS: bindings.text("12"),
			ALERT_ON_SUCCESS: bindings.text("false"),
			ALERT_ON_FAILURE: bindings.text("true"),
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			ALERT_EMAIL: bindings.text("autumn@autumnsgrove.com"),
			GROVEAUTH_DB: bindings.d1({
				name: "groveauth",
				id: "45eae4c7-8ae7-4078-9218-8e1677a4360f",
			}),
			GROVE_ENGINE_DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			GROVE_DOMAIN_JOBS_DB: bindings.d1({
				name: "grove-domain-jobs",
				id: "cd493112-a901-4f6d-aadf-a5ca78929557",
			}),
			AMBER_DB: bindings.d1({
				name: "amber",
				id: "f688021b-a986-495a-94bb-352354768a22",
			}),
			GROVE_CURIOS_DB: bindings.d1({
				name: "grove-curios-db",
				id: "b03756ad-30d7-427a-9a1b-ec2f6478fcbd",
			}),
			GROVE_OBSERVABILITY_DB: bindings.d1({
				name: "grove-observability-db",
				id: "59e70f9e-8f9c-4021-96e5-1e130e753766",
			}),
			METADATA_DB: bindings.d1({
				name: "grove-backups-db",
				id: "4ad25abc-f972-4159-ac81-578806709275",
			}),
			BACKUPS: bindings.r2({
				name: "grove-backups",
			}),
		},
	},
});
