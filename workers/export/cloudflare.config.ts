import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-export",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		workersDev: false,
		limits: {
			cpuMs: 300000,
		},
		observability: {
			enabled: true,
		},
		env: {
			ZEPHYR_URL: bindings.text("https://grove-zephyr.m7jv4v7npb.workers.dev"),
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			IMAGES: bindings.r2({
				name: "grove-media",
			}),
			EXPORTS_BUCKET: bindings.r2({
				name: "grove-exports",
			}),
			ZEPHYR: bindings.worker({
				worker: "grove-zephyr",
			}),
			EXPORT_WORKFLOW: bindings.workflow({
				name: "grove-export",
				worker: "grove-export",
				exportName: "ExportWorkflow",
			}),
		},
		exports: {
			ExportWorkflow: exports.workflow({
				name: "grove-export",
			}),
		},
	},
});
