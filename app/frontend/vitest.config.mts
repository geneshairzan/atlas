import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";

const env = config({ quiet: true }).parsed ?? {};

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    env: { ...env, STORAGE_DIR: env.STORAGE_DIR ? env.STORAGE_DIR : "./storage" },
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
