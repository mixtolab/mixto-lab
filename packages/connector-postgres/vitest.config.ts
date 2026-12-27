import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // La reserva de conexiones de cada archivo (ADR 0086). Toda la corrida comparte un tope.
    ...connectionGate({
      default: 8,
      files: { "src/postgres.test.ts": 10 },
    }),
    // Las conexiones de toda la corrida las acota la compuerta (arriba, ADR 0086), no esto. Los 4
    // hilos acotan el trabajo de CPU a la vez: con más, los plazos de las pruebas se pasan antes.
    maxWorkers: 4,
    // Las pruebas con base crean una base nueva por archivo y la cargan con los datos de la suite.
    hookTimeout: 30_000,
  },
});
