import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // La reserva de conexiones de cada archivo (ADR 0086). Toda la corrida comparte un tope.
    ...connectionGate({
      default: 8,
      files: {
        // Las pruebas de la compuerta abren las conexiones de reservas de mentira (de otro espacio
        // de llaves) y hasta diez intentos a la vez: esas no pasan por el conteo del archivo y
        // quedan cubiertas por esta reserva.
        "src/test-gate.test.ts": 16,
        // Estos lanzan procesos hijos que se conectan por su cuenta, fuera del conteo del proceso
        // de pruebas (migrar con un solo pool, y dos copias de `createTestDatabase`): su reserva
        // es la que cubre lo que abren (ADR 0086, "Lo que la compuerta no ve").
        "src/migrate.test.ts": 10,
        "src/test-database-cleanup.test.ts": 16,
      },
    }),
    // Las conexiones de toda la corrida las acota la compuerta (arriba, ADR 0086), no esto. Los 4
    // hilos acotan el trabajo de CPU a la vez: con más, los plazos de las pruebas se pasan antes.
    maxWorkers: 4,
    // Las pruebas con base crean una base nueva por archivo y le aplican las migraciones; con el
    // equipo cargado, crearla y borrarla pasa de los 10 s que trae Vitest.
    hookTimeout: 30_000,
  },
});
