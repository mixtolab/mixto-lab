import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Each file creates a database and accounts on each server: a few at a time.
    maxWorkers: 2,
    hookTimeout: 30_000,
  },
});
