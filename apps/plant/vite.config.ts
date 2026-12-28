import { createGroveViteConfig } from "@autumnsgrove/infra/vite";
import tailwindcss from "@tailwindcss/vite";

export default createGroveViteConfig({
	plugins: [tailwindcss()],
});
