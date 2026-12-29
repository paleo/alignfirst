import { defineConfig } from "vitest/config";
import { requireBuiltArtifacts, sharedCliArtifacts } from "../../scripts/test/built-artifacts.mjs";

requireBuiltArtifacts([
  ...sharedCliArtifacts,
  "packages/pi-jobs/dist/index.js",
  "packages/pi-jobs/index.js",
  "packages/pi-jobs/package.json",
]);

export default defineConfig({
  test: {
    setupFiles: ["../../scripts/test/isolate-alignfirst-home.mjs"],
    include: ["test/integration/**/*.test.ts"],
    testTimeout: 15000,
    hookTimeout: 15000,
    fileParallelism: false,
  },
});
