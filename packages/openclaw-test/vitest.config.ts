import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { exclude: ["test/built-cli-*.test.ts", "node_modules/**", "dist/**"] },
});
