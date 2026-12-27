/**
 * Cómo se prueba el conector con la suite de conformidad (ADR 0023). Quien prueba un conector
 * entrega un arnés: el conector, y una función `start` que levanta su fuente de prueba y le
 * carga los datos de la suite. Después la suite hace todo a través del conector, como lo haría
 * el motor.
 *
 *   pnpm conformance packages/connector-plantilla/src/testing/harness.ts#plantillaHarness
 *
 * Lo que tienes que darle a la suite, y por qué:
 * - `config`: una cuenta que puede leer todo lo cargado.
 * - `wrongCredential`: los mismos datos con una credencial que la fuente rechaza.
 * - `unreachable`: datos que apuntan a un servidor donde no atiende nadie.
 * - `noReadPermission`: una cuenta que entra pero no puede leer.
 * - `writer`: una cuenta que puede escribir, para comprobar que la prueba de conexión lo advierte.
 * - `partialWriter`: una que escribe solo en una parte (aquí, en la última tabla), para comprobar
 *   que la prueba de conexión no dice "no puede escribir" después de mirar solo lo primero.
 * - `path` y `read`: dónde quedó cada tabla de la suite y cómo pedirla.
 * - `slow` y `activeWork`: algo que tarda, para comprobar que cancelar corta, y cuántas lecturas
 *   siguen en curso en la fuente.
 * Si tu fuente no puede dar alguna (no tiene permisos, no tiene red), el arnés la omite y la suite
 * salta lo que no aplica diciéndolo en el informe: mira `ConformanceSource` en
 * `@mixto/connectors/conformance`.
 */
import type { ConnectorNetwork } from "@mixto/connectors";
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createTestContext } from "@mixto/connectors/testing";
import { createPlantillaConnector } from "../connector";
import { createFakeDriver, type FakeSource } from "./fake-source";

const HOST = "datos.ejemplo.test";
const ADDRESS = "10.20.30.40";
const PORT = 7000;
/** Un servidor que se resuelve pero donde no atiende ninguna fuente. */
const NOBODY_HOST = "nadie.ejemplo.test";
const NOBODY_ADDRESS = "10.20.30.99";
/** Las contraseñas de prueba son largas y reconocibles: la suite las busca donde no deben estar. */
const PASSWORD = "clave-de-prueba-7f3a";
const WRONG_PASSWORD = "otra-clave-equivocada-91";
/** Dónde quedan las tablas de la suite. */
const NAMESPACE = "conformidad";
const SLOW_TABLE = "lento";

export function plantillaHarness(): ConformanceHarness {
  const sources: FakeSource[] = [];
  const connector = createPlantillaConnector({ driver: createFakeDriver(sources) });
  return {
    connector,
    abortWithinMs: 1000,
    checkTimeoutMs: 20_000,
    // Si subes `settingsVersion` en el manifiesto, la suite necesita un ejemplo de lo que guardaba
    // cada versión anterior, tal como lo guardaba (con `resource` si esa versión cambió las
    // opciones del recurso):
    //   storedExamples: {
    //     1: { config: { server: HOST, port: PORT, user: "lectora", password: PASSWORD } },
    //   },

    async start(fixture: ConformanceFixture): Promise<ConformanceSource> {
      const source: FakeSource = {
        address: ADDRESS,
        port: PORT,
        running: 0,
        accounts: [
          { user: "lectora", password: PASSWORD, canRead: true, canWrite: false },
          { user: "editora", password: PASSWORD, canRead: true, canWrite: true },
          { user: "sin-permiso", password: PASSWORD, canRead: false, canWrite: false },
          {
            user: "editora-parcial",
            password: PASSWORD,
            canRead: true,
            canWrite: false,
            writableTables: [[NAMESPACE, SLOW_TABLE]],
          },
        ],
        tables: [
          ...fixture.tables.map((table) => ({
            path: [NAMESPACE, table.name],
            columns: table.columns,
            rows: table.rows,
          })),
          // Una fila cada 50 ms: cien filas tardan cinco segundos en entregarse.
          {
            path: [NAMESPACE, SLOW_TABLE],
            columns: [{ name: "id", type: "integer" as const }],
            rows: Array.from({ length: 100 }, (_, index) => [index + 1]),
            rowDelayMs: 50,
          },
        ],
      };
      sources.splice(0, sources.length, source);

      // La red de prueba conoce solo los nombres que le damos.
      const network: ConnectorNetwork = createTestContext({
        hosts: { [HOST]: ADDRESS, [NOBODY_HOST]: NOBODY_ADDRESS },
      }).network;
      const config = { host: HOST, port: PORT, user: "lectora", password: PASSWORD };
      const pathOf = (key: FixtureTableKey) => {
        const table = fixture.tables.find((t) => t.key === key);
        return table ? [NAMESPACE, table.name] : undefined;
      };

      return {
        network,
        config,
        wrongCredential: { ...config, password: WRONG_PASSWORD },
        unreachable: { ...config, host: NOBODY_HOST },
        noReadPermission: { ...config, user: "sin-permiso" },
        writer: { ...config, user: "editora" },
        partialWriter: { ...config, user: "editora-parcial" },
        path: pathOf,
        read: (key) => {
          const path = pathOf(key);
          return path ? { resource: path, options: {} } : { options: {} };
        },
        slow: { read: { resource: [NAMESPACE, SLOW_TABLE], options: {} } },
        activeWork: async () => source.running,
        async stop() {
          sources.splice(0, sources.length);
        },
      };
    },
  };
}
