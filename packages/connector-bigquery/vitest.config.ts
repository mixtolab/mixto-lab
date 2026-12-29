import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The conformance suite generates key pairs and waits on fake slow queries.
    hookTimeout: 30_000,
  },
});
