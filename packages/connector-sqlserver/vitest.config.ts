import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Each file creates a database and accounts on the server: a few at a time.
    maxWorkers: 2,
    // Creating databases and accounts on the server takes seconds, and more with the machine
    // loaded.
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
