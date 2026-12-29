/**
 * How the fake connectors are tested with the conformance suite: an in-memory source that loads the
 * suite data, with accounts of each class and a slow table to cancel.
 *
 * It serves as an example for whoever writes the harness of a real connector, and is run the same
 * way:
 *
 *   pnpm conformance packages/connectors/src/testing/memory-harness.ts#memorySqlHarness
 */

import type { ConformanceFixture, FixtureTable, FixtureTableKey } from "../conformance/fixture";
import type {
  ConformanceHarness,
  ConformanceSource,
  FixtureRead,
  StoredExample,
} from "../conformance/harness";
import type { AnyConnector } from "../connector";
import { qualifiedName } from "../manifest";
import { createTestContext } from "./context";
import { createMemoryInlineConnector } from "./memory-inline-connector";
import { createMemoryRowsConnector } from "./memory-rows-connector";
import {
  createMemorySource,
  type MemorySource,
  type MemoryTable,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
  SAMPLE_PORT,
} from "./memory-source";
import { createMemorySqlConnector } from "./memory-sql-connector";

/** Where the suite tables end up in the in-memory source. */
export const CONFORMANCE_NAMESPACE = "conformidad";
/** A server that resolves but where no source answers. */
const NOBODY_HOST = "nadie.ejemplo.test";
const NOBODY_ADDRESS = "10.20.30.99";
/** A password the source rejects, also long and recognizable. */
export const WRONG_PASSWORD = "otra-clave-equivocada-91";
const SLOW_TABLE = "lento";

export interface MemoryHarnessOptions {
  /** Builds the connector on the sources. The tests change it for a broken version. */
  readonly connector: (sources: readonly MemorySource[]) => AnyConnector;
  readonly storedExamples?: Readonly<Record<number, StoredExample>>;
  /** Without the slow table, the suite cannot test that cancelling cuts. */
  readonly withoutSlowTable?: boolean;
  /** Without odd names, as a source that does not admit them would. */
  readonly hostileNamesUnsupported?: string;
  /** The password of the source accounts. By default, the example one. */
  readonly password?: string;
}

/**
 * The table of the suite that arrives as an uploaded file when the connector declares
 * `resource.upload` (`memory-rows`). A connector that declares uploads tests them: the suite
 * demands that some of the tables it reads arrive uploaded (ADR 0100). It is `long` because its
 * values bring no commas or line breaks, which is all the fake connector knows how to read.
 */
const UPLOADED_TABLE: FixtureTableKey = "long";

/** A table of the suite as a CSV file in UTF-8, with the type of each column that is not text. */
function uploadedRead(table: FixtureTable): FixtureRead {
  const lines = [table.columns.map((column) => column.name), ...table.rows];
  const bytes = new TextEncoder().encode(`${lines.map((line) => line.join(",")).join("\n")}\n`);
  return {
    options: {},
    upload: {
      name: `${table.name}.csv`,
      size: bytes.byteLength,
      async *stream() {
        yield bytes;
      },
    },
    typeOverrides: Object.fromEntries(
      table.columns
        .filter((column) => column.type !== "text")
        .map((column) => [column.name, column.type]),
    ),
  };
}

/** A table that delivers a row every 50 ms: it takes five seconds to deliver everything. */
function slowTable(): MemoryTable {
  return {
    path: [CONFORMANCE_NAMESPACE, SLOW_TABLE],
    columns: [{ name: "id", type: "integer" }],
    rows: Array.from({ length: 100 }, (_, index) => [index + 1]),
    batchDelayMs: 50,
  };
}

export function memoryHarness(options: MemoryHarnessOptions): ConformanceHarness {
  const sources: MemorySource[] = [];
  const connector = options.connector(sources);
  const { manifest } = connector;
  const uploads = manifest.family !== "sql" && manifest.resource.upload !== undefined;
  return {
    connector,
    ...(options.storedExamples ? { storedExamples: options.storedExamples } : {}),
    abortWithinMs: 1000,
    checkTimeoutMs: 20_000,

    async start(fixture: ConformanceFixture): Promise<ConformanceSource> {
      const password = options.password ?? SAMPLE_PASSWORD;
      const hostile: readonly FixtureTableKey[] = ["hostile_column", "hostile_table"];
      const skipped = options.hostileNamesUnsupported === undefined ? [] : hostile;
      const tables: MemoryTable[] = fixture.tables
        .filter((table) => !skipped.includes(table.key))
        .map((table) => ({
          path: [CONFORMANCE_NAMESPACE, table.name],
          kind: "table",
          columns: table.columns,
          rows: table.rows,
        }));
      if (!options.withoutSlowTable) tables.push(slowTable());
      const source = createMemorySource({
        address: SAMPLE_ADDRESS,
        port: SAMPLE_PORT,
        version: "memory 1.0",
        accounts: [
          { user: "lectora", password, canRead: true, canWrite: false },
          { user: "editora", password, canRead: true, canWrite: true },
          { user: "sin-permiso", password, canRead: false, canWrite: false },
          // It writes only on the last table: whoever looks only at the first does not see it.
          {
            user: "editora-parcial",
            password,
            canRead: true,
            canWrite: false,
            writableTables: tables.slice(-1).map((table) => table.path),
          },
        ],
        tables,
      });
      sources.splice(0, sources.length, source);
      const network = createTestContext({
        hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS, [NOBODY_HOST]: NOBODY_ADDRESS },
      }).network;
      const config = {
        host: SAMPLE_HOST,
        port: SAMPLE_PORT,
        user: "lectora",
        password,
      };
      const tableOf = (key: FixtureTableKey) => fixture.tables.find((t) => t.key === key);
      const pathOf = (key: FixtureTableKey) => {
        if (skipped.includes(key)) return undefined;
        const table = tableOf(key);
        return table ? [CONFORMANCE_NAMESPACE, table.name] : undefined;
      };
      const slowPath = [CONFORMANCE_NAMESPACE, SLOW_TABLE];
      const slow =
        options.withoutSlowTable === true
          ? undefined
          : manifest.family === "sql"
            ? { sql: `SELECT * FROM ${qualifiedName(manifest.dialect, slowPath)}` }
            : { read: { resource: slowPath, options: {} } };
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
          const uploaded = uploads && key === UPLOADED_TABLE ? tableOf(key) : undefined;
          if (uploaded !== undefined) return uploadedRead(uploaded);
          const path = pathOf(key);
          return path ? { resource: path, options: {} } : { options: {} };
        },
        ...(options.hostileNamesUnsupported === undefined
          ? {}
          : { hostileNamesUnsupported: options.hostileNamesUnsupported }),
        ...(slow ? { slow } : {}),
        activeWork: async () => source.activity.running,
        async stop() {
          sources.splice(0, sources.length);
        },
      };
    },
  };
}

/** What version 1 of `memory-sql` saved: the server was called `server`. */
export const MEMORY_SQL_STORED_V1: StoredExample = {
  config: { server: SAMPLE_HOST, port: SAMPLE_PORT, user: "lectora", password: SAMPLE_PASSWORD },
};

export function memorySqlHarness(): ConformanceHarness {
  return memoryHarness({
    connector: createMemorySqlConnector,
    storedExamples: { 1: MEMORY_SQL_STORED_V1 },
  });
}

export function memoryRowsHarness(): ConformanceHarness {
  return memoryHarness({ connector: createMemoryRowsConnector });
}

export function memoryInlineHarness(): ConformanceHarness {
  return memoryHarness({ connector: createMemoryInlineConnector });
}
