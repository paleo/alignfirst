import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["../../scripts/test/isolate-alignfirst-home.mjs"],
    exclude: ["test/e2e/**", "node_modules/**", "dist/**"],
  },
});
