import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig((ctx) => {
	switch (ctx.mode) {
		case "dev": {
			return {
				worker: {
					name: "forage-dev",
					compatibilityDate: "2025-12-01",
					entrypoint: "src/index.ts",
					observability: {
						logs: {
							enabled: true,
							headSamplingRate: 1,
							invocationLogs: true,
						},
					},
					env: {
						ENVIRONMENT: bindings.text("development"),
						MAX_BATCHES: bindings.text("2"),
						TARGET_RESULTS: bindings.text("25"),
						DRIVER_PROVIDER: bindings.text("openrouter"),
						SWARM_PROVIDER: bindings.text("openrouter"),
						USE_CEREBRAS_RDAP: bindings.text("false"),
						SEARCH_JOB: bindings.durableObject({
							worker: "forage-dev",
							exportName: "SearchJobDO",
						}),
						AI: bindings.ai({}),
					},
					exports: {
						SearchJobDO: exports.durableObject({
							storage: "sqlite",
						}),
					},
				},
			};
		}
		default: {
			return {
				worker: {
					name: "forage",
					compatibilityDate: "2025-12-01",
					entrypoint: "src/index.ts",
					observability: {
						logs: {
							enabled: true,
							headSamplingRate: 1,
							invocationLogs: true,
						},
					},
					env: {
						ENVIRONMENT: bindings.text("production"),
						MAX_BATCHES: bindings.text("6"),
						TARGET_RESULTS: bindings.text("25"),
						DRIVER_PROVIDER: bindings.text("openrouter"),
						SWARM_PROVIDER: bindings.text("openrouter"),
						USE_CEREBRAS_RDAP: bindings.text("false"),
						DB: bindings.d1({
							name: "forage-jobs",
							id: "cd493112-a901-4f6d-aadf-a5ca78929557",
						}),
						AUTH: bindings.worker({
							worker: "groveauth",
						}),
						ZEPHYR: bindings.worker({
							worker: "grove-zephyr",
						}),
						SEARCH_JOB: bindings.durableObject({
							worker: "forage",
							exportName: "SearchJobDO",
						}),
						AI: bindings.ai({}),
					},
					exports: {
						SearchJobDO: exports.durableObject({
							storage: "sqlite",
						}),
					},
				},
			};
		}
	}
});
