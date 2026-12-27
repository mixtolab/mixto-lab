import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Cada archivo crea una base y cuentas en cada servidor: de a pocos a la vez.
    maxWorkers: 2,
    hookTimeout: 30_000,
  },
});
