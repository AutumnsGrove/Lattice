import { createGroveViteConfig } from "@autumnsgrove/infra/vite";
import tailwindcss from "@tailwindcss/vite";

export default createGroveViteConfig({
	plugins: [tailwindcss()],
	optimizeDeps: {
		exclude: ["gray-matter"],
	},
	build: {
		rollupOptions: {
			// gray-matter is excluded from dependency pre-bundling and externalized
			external: ["gray-matter"],
		},
	},
});
