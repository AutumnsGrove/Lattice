import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "grove-amber",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		env: {
			// GroveAuth Service Binding (Heartwood — auth API)
			AUTH: bindings.worker({ worker: "groveauth" }),
			// Pulse Collector Service Binding (product observability)
			PULSE_COLLECTOR: bindings.worker({ worker: "grove-pulse-collector" }),
		},
	},
});
