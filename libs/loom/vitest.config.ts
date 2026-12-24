import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		globals: true,
	},
	resolve: {
		alias: {
			// `LoomDO` extends workerd's `DurableObject`, which Node cannot resolve.
			// The lifecycle tests do not need a real runtime — see the stub.
			"cloudflare:workers": path.resolve(__dirname, "test/stubs/cloudflare-workers.ts"),
		},
	},
});
