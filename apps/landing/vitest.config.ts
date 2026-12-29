import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import path from "path";

export default defineConfig({
  plugins: [svelte()],
  test: {
    include: ["src/**/*.{test,spec}.{js,ts}"],
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/lib/test-mocks/setup.ts"],
    alias: {
      $lib: "/src/lib",
      "cloudflare:workers": path.resolve("../../libs/infra/src/testing/cloudflare-workers.ts"),
      // Mock SvelteKit modules for vitest (used by engine package components)
      "$app/env": path.resolve("./src/lib/test-mocks/app-env.ts"),
      "$app/navigation": path.resolve("./src/lib/test-mocks/app-navigation.ts"),
      "$app/state": path.resolve("./src/lib/test-mocks/app-state.ts"),
    },
  },
  resolve: {
    // Ensure Svelte resolves to client-side code in tests
    conditions: ["browser", "svelte"],
  },
});
