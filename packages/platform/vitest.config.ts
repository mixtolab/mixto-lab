import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // La reserva de conexiones de cada archivo (ADR 0086). Toda la corrida comparte un tope.
    ...connectionGate({
      default: 8,
      files: {
        // Estos archivos abren más que un archivo común (medido, ADR 0086): guardan varios
        // almacenes abiertos hasta el final, o varios hilos de trabajo a la vez.
        "src/materialization/legacy.test.ts": 40,
        "src/jobs/jobs.test.ts": 20,
        // Lanza dos procesos hijos de hasta dos conexiones cada uno (dos instancias que limpian a la
        // vez): cuentan en su reserva, además del pool de la prueba (ADR 0116).
        "src/jobs/query-run-prune.test.ts": 12,
        "src/materialization/postgres.test.ts": 18,
        "src/materialization/service.test.ts": 10,
        "src/result-cache/result-cache.test.ts": 12,
      },
    }),
    // Las conexiones de toda la corrida las acota la compuerta (arriba, ADR 0086), no esto. Los 4
    // hilos acotan el trabajo de CPU a la vez: con más, los plazos de las pruebas se pasan antes.
    maxWorkers: 4,
    // Las pruebas con base crean una base nueva por archivo y le aplican las migraciones.
    hookTimeout: 30_000,
  },
});
