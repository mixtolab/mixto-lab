/**
 * Cómo se prueban los conectores de mentira con la suite de conformidad: una fuente en memoria
 * que carga los datos de la suite, con cuentas de cada clase y una tabla lenta para cancelar.
 *
 * Sirve de ejemplo para quien escriba el arnés de un conector de verdad, y se corre igual:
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

/** Dónde quedan las tablas de la suite en la fuente en memoria. */
export const CONFORMANCE_NAMESPACE = "conformidad";
/** Un servidor que se resuelve pero donde no atiende ninguna fuente. */
const NOBODY_HOST = "nadie.ejemplo.test";
const NOBODY_ADDRESS = "10.20.30.99";
/** Una contraseña que la fuente rechaza, también larga y reconocible. */
export const WRONG_PASSWORD = "otra-clave-equivocada-91";
const SLOW_TABLE = "lento";

export interface MemoryHarnessOptions {
  /** Arma el conector sobre las fuentes. Las pruebas lo cambian por una versión rota. */
  readonly connector: (sources: readonly MemorySource[]) => AnyConnector;
  readonly storedExamples?: Readonly<Record<number, StoredExample>>;
  /** Sin la tabla lenta, la suite no puede probar que cancelar corta. */
  readonly withoutSlowTable?: boolean;
  /** Sin nombres raros, como haría una fuente que no los admite. */
  readonly hostileNamesUnsupported?: string;
  /** La contraseña de las cuentas de la fuente. Por defecto, la de ejemplo. */
  readonly password?: string;
}

/**
 * La tabla de la suite que llega como archivo subido cuando el conector declara `resource.upload`
 * (`memory-rows`). Un conector que declara subidas las prueba: la suite exige que alguna de las
 * tablas que lee llegue subida (ADR 0100). Es `long` porque sus valores no traen comas ni saltos
 * de línea, que es todo lo que sabe leer el conector de mentira.
 */
const UPLOADED_TABLE: FixtureTableKey = "long";

/** Una tabla de la suite como archivo CSV en UTF-8, con el tipo de cada columna que no es texto. */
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

/** Una tabla que entrega una fila cada 50 ms: tarda cinco segundos en entregarlo todo. */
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
          // Escribe solo en la última tabla: quien mire solo la primera no lo ve.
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

/** Lo que guardaba la versión 1 de `memory-sql`: el servidor se llamaba `server`. */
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
