import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // La suite de conformidad genera pares de llaves y espera consultas lentas de mentira.
    hookTimeout: 30_000,
  },
});
