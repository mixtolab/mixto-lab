/**
 * A complete test environment for the warehouse connector: the fake source loaded with the suite
 * data, accounts of each class with their keys (generated at startup, no keys kept in the
 * repository) and the network through which the connector reaches it.
 *
 * The network is of two classes, and both pass the same suite:
 * - That of the process (by default): `fetch` hands the request to the fake source without sockets.
 *   The harness uses it, which cannot import `node:http` (rule 5 of `check-deps`).
 * - One given by whoever tests (`transport`): for example, the real network gateway in front of a
 *   local server, which covers the destination check, the headers and the real reading.
 */
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import {
  type ConnectorNetwork,
  type FieldValues,
  qualifiedName,
  SourceError,
} from "@mixto/connectors";
import type {
  ConformanceFixture,
  FixtureTable,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { BIGQUERY_MANIFEST } from "../manifest";
import {
  createSimulatedSource,
  type SimAccess,
  type SimAccount,
  type SimColumn,
  type SimTable,
  type SimulatedSource,
} from "./simulated-source";

export const SIMULATED_PROJECT = "proyecto-de-prueba";
export const SIMULATED_DATASET = "conformidad";
export const SLOW_TABLE = "lento";
const API_HOST = "api.bodega.test";
const TOKEN_HOST = "acceso.bodega.test";
const NOBODY_HOST = "nadie.bodega.test";

/** The names of the fake source's accounts. */
export const SIMULATED_EMAILS = {
  reader: "lectora@proyecto-de-prueba.cuentas.test",
  writer: "editora@proyecto-de-prueba.cuentas.test",
  /** It reads everything and writes only on one table, which is not the first the source lists. */
  partial: "editora-parcial@proyecto-de-prueba.cuentas.test",
  nobody: "sin-permiso@proyecto-de-prueba.cuentas.test",
} as const;

/** The table the `partial` account writes on: that of the malicious values of the suite. */
export const PARTIAL_WRITER_TABLE = "hostil";

/** Why the source does not admit the odd names of the suite. It stays in the report. */
export const HOSTILE_NAMES_REASON =
  "table names admit only letters, marks, numbers, connectors, dashes and spaces, and column names admit no double quotes, backticks, brackets or backslashes";

const COLUMN_TYPES = {
  text: "STRING",
  integer: "INTEGER",
  decimal: "NUMERIC",
  float: "FLOAT",
  boolean: "BOOLEAN",
  date: "DATE",
  datetime: "DATETIME",
  time: "TIME",
  json: "JSON",
  binary: "BYTES",
} as const;

/** The source type of a column. An instant (with `Z`) is TIMESTAMP; a clock time, no. */
function typeOf(table: FixtureTable, index: number): string {
  const column = table.columns[index];
  if (!column) return "STRING";
  if (column.type !== "datetime") return COLUMN_TYPES[column.type];
  const sample = table.rows.map((row) => row[index]).find((value) => typeof value === "string");
  return typeof sample === "string" && sample.endsWith("Z") ? "TIMESTAMP" : "DATETIME";
}

function simTableOf(table: FixtureTable): SimTable {
  const columns: SimColumn[] = table.columns.map((column, index) => ({
    name: column.name,
    type: typeOf(table, index),
  }));
  return { dataset: SIMULATED_DATASET, name: table.name, columns, rows: table.rows };
}

/** The slow table: a hundred rows and a job that keeps running ten seconds. */
function slowTable(): SimTable {
  return {
    dataset: SIMULATED_DATASET,
    name: SLOW_TABLE,
    columns: [{ name: "id", type: "INTEGER" }],
    rows: Array.from({ length: 100 }, (_, index) => [index + 1]),
    runMs: 10_000,
  };
}

function pairOf(): { publicKey: KeyObject; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    publicKey,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** Where the connector reaches the fake source. */
export interface SimulatedTransport {
  readonly network: ConnectorNetwork;
  /** The address of the API and that of the access token, as the person types them. */
  readonly apiUrl: string;
  readonly tokenUrl: string;
  /** Addresses where nobody answers. */
  readonly unreachableApiUrl: string;
  readonly unreachableTokenUrl: string;
  stop(): Promise<void>;
}

/** Builds the network for a source. */
export type TransportFactory = (source: SimulatedSource) => Promise<SimulatedTransport>;

/** Waits for a response, but stops waiting for it if cancelled. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined) {
  // If nobody gets to wait for the job after cancelling, that it is not left without an owner.
  work.catch(() => undefined);
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

/** The process network: fake names that reach the source, and one where there is nobody. */
export const inProcessTransport: TransportFactory = async (source) => ({
  network: {
    async endpoint(target) {
      return { host: "10.20.30.40", port: target.port, serverName: target.host };
    },
    async fetch(url, init) {
      const address = new URL(String(url));
      if (address.hostname !== API_HOST && address.hostname !== TOKEN_HOST) {
        throw new SourceError("unavailable", "The server could not be reached");
      }
      const request = new Request(address, init);
      return untilAborted(source.handle(request), init?.signal);
    },
  },
  apiUrl: `https://${API_HOST}`,
  tokenUrl: `https://${TOKEN_HOST}/token`,
  unreachableApiUrl: `https://${NOBODY_HOST}`,
  unreachableTokenUrl: `https://${NOBODY_HOST}/token`,
  async stop() {},
});

export interface Simulation {
  readonly source: SimulatedSource;
  readonly network: ConnectorNetwork;
  /** An account that reads. */
  readonly config: FieldValues;
  /** The same data, with a key the source does not know. */
  readonly wrongCredential: FieldValues;
  readonly unreachable: FieldValues;
  readonly noReadPermission: FieldValues;
  readonly writer: FieldValues;
  /** An account that writes only on a table that is not the first. */
  readonly partialWriter: FieldValues;
  /** The data of an account with its key, in case the test needs others. */
  configFor(email: string, privateKeyPem: string, extra?: FieldValues): FieldValues;
  /** The texts that cannot appear in any error, log or result. */
  readonly secrets: readonly string[];
  /** Where a table of the suite ended up, or `undefined` if the source does not admit it. */
  pathOf(key: FixtureTableKey): readonly string[] | undefined;
  /** The query that takes long: it serves to cut halfway. */
  readonly slowSql: string;
  stop(): Promise<void>;
}

export interface SimulationOptions {
  readonly transport?: TransportFactory;
  readonly access?: Partial<Record<keyof typeof SIMULATED_EMAILS, SimAccess>>;
  readonly tokenSeconds?: number;
  readonly now?: () => number;
  /** How many bytes the source says it reads of each table (by name). */
  readonly scanBytes?: Readonly<Record<string, number>>;
  /** How many bytes the dry run of each table says, if it is not what is read (by name). */
  readonly dryRunBytes?: Readonly<Record<string, number>>;
  /** Where the jobs of the fake source run (by default, `US`). */
  readonly location?: string;
  /** What the source says each query is, instead of what it would say (`null`: it does not say). */
  readonly statementTypeOf?: (sql: string) => string | null | undefined;
  /** Extra empty tables, in another dataset, to test with a large source. */
  readonly extraTables?: number;
  /** Without the slow table: with data without tables, the source is left empty. */
  readonly withoutSlowTable?: boolean;
  /** Which tables the `partial` account writes on (by name). By default, only on one. */
  readonly partialWrites?: readonly string[];
  /** Tables the source does not let one ask permissions about (by name). */
  readonly permissionCheckDenied?: readonly string[];
}

/** The dataset of the extra tables, and what each one is called. */
export const EXTRA_DATASET = "de_mas";
export const extraTableName = (index: number) => `tabla_${String(index + 1).padStart(4, "0")}`;

function extraTable(index: number): SimTable {
  return {
    dataset: EXTRA_DATASET,
    name: extraTableName(index),
    columns: [{ name: "id", type: "INTEGER" }],
    rows: [],
  };
}

const HOSTILE: readonly FixtureTableKey[] = ["hostile_column", "hostile_table"];

export async function startSimulation(
  fixture: ConformanceFixture,
  options: SimulationOptions = {},
): Promise<Simulation> {
  const good = pairOf();
  const other = pairOf();
  const kept = fixture.tables.filter((table) => !HOSTILE.includes(table.key));
  const access = options.access ?? {};
  const accounts: SimAccount[] = [
    { email: SIMULATED_EMAILS.reader, publicKey: good.publicKey, access: access.reader ?? "read" },
    { email: SIMULATED_EMAILS.writer, publicKey: good.publicKey, access: access.writer ?? "write" },
    {
      email: SIMULATED_EMAILS.partial,
      publicKey: good.publicKey,
      access: access.partial ?? "read",
      writableTables: options.partialWrites ?? [PARTIAL_WRITER_TABLE],
    },
    { email: SIMULATED_EMAILS.nobody, publicKey: good.publicKey, access: access.nobody ?? "none" },
  ];
  const extra = Array.from({ length: options.extraTables ?? 0 }, (_, index) => extraTable(index));
  const slow = options.withoutSlowTable ? [] : [slowTable()];
  const tables = [...kept.map(simTableOf), ...slow, ...extra].map((table) => {
    const scanBytes = options.scanBytes?.[table.name];
    const dryRunBytes = options.dryRunBytes?.[table.name];
    return {
      ...table,
      ...(scanBytes === undefined ? {} : { scanBytes }),
      ...(dryRunBytes === undefined ? {} : { dryRunBytes }),
    };
  });
  const source = createSimulatedSource({
    projectId: SIMULATED_PROJECT,
    accounts,
    tables,
    ...(options.tokenSeconds === undefined ? {} : { tokenSeconds: options.tokenSeconds }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.location === undefined ? {} : { location: options.location }),
    ...(options.statementTypeOf === undefined ? {} : { statementTypeOf: options.statementTypeOf }),
    ...(options.permissionCheckDenied === undefined
      ? {}
      : { permissionCheckDenied: options.permissionCheckDenied }),
  });
  const transport = await (options.transport ?? inProcessTransport)(source);

  const keyFile = (email: string, privateKeyPem: string): string =>
    JSON.stringify({
      type: "service_account",
      project_id: SIMULATED_PROJECT,
      private_key_id: "llave-de-prueba-1",
      private_key: privateKeyPem,
      client_email: email,
      token_uri: transport.tokenUrl,
    });
  const configFor = (email: string, privateKeyPem: string, extra: FieldValues = {}) => ({
    credentials: keyFile(email, privateKeyPem),
    projectId: SIMULATED_PROJECT,
    apiUrl: transport.apiUrl,
    tokenUrl: transport.tokenUrl,
    ...extra,
  });
  const config = configFor(SIMULATED_EMAILS.reader, good.privateKeyPem);
  const writer = configFor(SIMULATED_EMAILS.writer, good.privateKeyPem);
  const partialWriter = configFor(SIMULATED_EMAILS.partial, good.privateKeyPem);
  const noReadPermission = configFor(SIMULATED_EMAILS.nobody, good.privateKeyPem);
  const wrongCredential = configFor(SIMULATED_EMAILS.reader, other.privateKeyPem);
  const unreachable = {
    ...config,
    apiUrl: transport.unreachableApiUrl,
    tokenUrl: transport.unreachableTokenUrl,
  };
  const { dialect } = BIGQUERY_MANIFEST;
  return {
    source,
    network: transport.network,
    config,
    wrongCredential,
    unreachable,
    noReadPermission,
    writer,
    partialWriter,
    configFor,
    secrets: [good.privateKeyPem, other.privateKeyPem],
    pathOf(key) {
      const table = kept.find((candidate) => candidate.key === key);
      return table ? [SIMULATED_DATASET, table.name] : undefined;
    },
    slowSql: `SELECT * FROM ${qualifiedName(dialect, [SIMULATED_DATASET, SLOW_TABLE])}`,
    stop: () => transport.stop(),
  };
}
