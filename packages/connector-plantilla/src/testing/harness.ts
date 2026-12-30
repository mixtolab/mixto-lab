/**
 * How the connector is tested with the conformance suite (ADR 0023). Whoever tests a connector
 * delivers a harness: the connector, and a `start` function that raises its test source and loads
 * the suite data into it. Then the suite does everything through the connector, as the engine
 * would.
 *
 *   pnpm conformance packages/connector-plantilla/src/testing/harness.ts#plantillaHarness
 *
 * What you have to give the suite, and why:
 * - `config`: an account that can read everything loaded.
 * - `wrongCredential`: the same data with a credential the source rejects.
 * - `unreachable`: data pointing to a server where nobody answers.
 * - `noReadPermission`: an account that signs in but cannot read.
 * - `writer`: an account that can write, to check that the connection test warns about it.
 * - `partialWriter`: one that writes only on a part (here, on the last table), to check
 *   that the connection test does not say "cannot write" after looking only at the first.
 * - `path` and `read`: where each table of the suite ended up and how to ask for it.
 * - `slow` and `activeWork`: something that takes long, to check that cancelling cuts, and how many
 *   reads
 *   are still in progress in the source. If your source cannot give some (it has no permissions, has no network), the harness omits it and the suite skips what does not apply saying so in the report: see `ConformanceSource` in `@mixto/connectors/conformance`.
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
/** A server that resolves but where no source answers. */
const NOBODY_HOST = "nadie.ejemplo.test";
const NOBODY_ADDRESS = "10.20.30.99";
/** Test passwords are long and recognizable: the suite looks for them where they must not be. */
const PASSWORD = "clave-de-prueba-7f3a";
const WRONG_PASSWORD = "otra-clave-equivocada-91";
/** Where the suite tables end up. */
const NAMESPACE = "conformidad";
const SLOW_TABLE = "lento";

export function plantillaHarness(): ConformanceHarness {
  const sources: FakeSource[] = [];
  const connector = createPlantillaConnector({ driver: createFakeDriver(sources) });
  return {
    connector,
    abortWithinMs: 1000,
    checkTimeoutMs: 20_000,
    // If you raise `settingsVersion` in the manifest, the suite needs an example of what each
    // previous version saved, just as it saved it (with `resource` if that version changed the
    // resource options):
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
          // A row every 50 ms: a hundred rows take five seconds to be delivered.
          {
            path: [NAMESPACE, SLOW_TABLE],
            columns: [{ name: "id", type: "integer" as const }],
            rows: Array.from({ length: 100 }, (_, index) => [index + 1]),
            rowDelayMs: 50,
          },
        ],
      };
      sources.splice(0, sources.length, source);

      // The test network knows only the names we give it.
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
