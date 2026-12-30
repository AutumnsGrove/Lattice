import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    coverage: {
      reporter: ["text", "json", "html"],
      exclude: ["node_modules/", "src/db/migrations/"],
    },
  },
  resolve: {
    alias: {
      "@": "./src",
      "cloudflare:workers": new URL("../../libs/infra/src/testing/cloudflare-workers.ts", import.meta.url)
        .pathname,
    },
  },
});
