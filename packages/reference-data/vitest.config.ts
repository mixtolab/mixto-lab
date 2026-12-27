import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // La reserva de conexiones de cada archivo (ADR 0086). Toda la corrida comparte un tope.
    ...connectionGate({ default: 6 }),
    // La carga crea una base por archivo y la llena.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
