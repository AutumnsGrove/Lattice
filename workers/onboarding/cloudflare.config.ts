import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-onboarding",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		env: {
			ZEPHYR: bindings.worker({
				worker: "grove-zephyr",
			}),
			ONBOARDING_AGENT: bindings.durableObject({
				worker: "grove-onboarding",
				exportName: "OnboardingAgent",
			}),
		},
		exports: {
			OnboardingAgent: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
