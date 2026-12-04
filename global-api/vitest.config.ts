import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.spec.ts"],
    environment: "node",
  },
  resolve: {
    alias: {
      "@common": resolve(__dirname, "src/common"),
      "@modules": resolve(__dirname, "src/modules"),
    },
  },
});
