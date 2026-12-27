import { fileURLToPath } from "node:url";
import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

const gate = connectionGate({
  default: 8,
  files: {
    // Más que un archivo común (medido, ADR 0086).
    "src/server/query-cache.test.ts": 20,
    // Abre otra base para simular un segundo proceso (tarea 31).
    "src/server/query-cache-stale.test.ts": 20,
    "src/server/connection-delete.test.ts": 10,
    "src/server/query-slots.test.ts": 14,
    // Lanza un proceso hijo (el comando) que abre su propia conexión: cuenta en su reserva.
    "src/ops/reset-link.test.ts": 10,
    // Lanza dos procesos hijos (dos apps que entran a la vez), de hasta dos conexiones cada
    // uno: cuentan en su reserva, además del pool de la prueba (ADR 0112).
    "src/server/auth/session-cap-processes.test.ts": 12,
    // Abre un segundo grupo de cuatro conexiones, como otra instancia de la app, para las
    // entradas que esperan su turno: cuentan además del pool de la prueba (ADR 0112).
    "src/server/auth/session-lifecycle.test.ts": 12,
    // Tres instancias de verdad (procesos de Node) con un pool de 6 conexiones cada una, que no
    // cuentan en el proceso de la prueba pero sí aquí, además de las de la prueba (5): 23 y
    // margen (tarea 24, ADR 0114).
    "src/server/query-load.test.ts": 28,
    // Dos instancias más (dos pools) además de la base de la prueba, compitiendo por un tope.
    "src/server/query-slots-person.test.ts": 12,
    "src/server/query-slots-isolation.test.ts": 12,
  },
});

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // La app compila JSX con Next (jsx: preserve); las pruebas lo transforman aquí.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    // La reserva de conexiones de cada archivo (ADR 0086). Toda la corrida comparte un tope.
    ...gate,
    // La compuerta trae su propio arranque; el vigía del costo real va antes. Vitest corre los
    // afterAll de los arranques al revés y corta en el primero que lanza: así el del vigía corre
    // último, y aunque falle, la compuerta ya soltó su reserva. El vigía falla el archivo que
    // transforma con el costo de la app sin estar en su lista (ADR 0207).
    setupFiles: ["./src/server/auth/testing/real-cost-watch.ts", ...gate.setupFiles],
    // Los recorridos de e2e/ los corre Playwright, no Vitest.
    exclude: ["e2e/**", "node_modules/**"],
    // Las conexiones de toda la corrida las acota la compuerta (arriba, ADR 0086), no esto. Los 4
    // hilos acotan el trabajo de CPU a la vez: 30 archivos de web crean su propia base de prueba,
    // y con más hilos se pisan los plazos.
    maxWorkers: 4,
    // Las pruebas con base crean una base nueva cada una; con más hilos se pisan los tiempos.
    hookTimeout: 30_000,
  },
});
