/**
 * Un entorno de prueba completo para el conector de la bodega: la fuente de mentira cargada con
 * los datos de la suite, cuentas de cada clase con sus llaves (generadas al arrancar, nada de
 * llaves guardadas en el repositorio) y la red por la que el conector llega a ella.
 *
 * La red es de dos clases, y las dos pasan la misma suite:
 * - La del proceso (por defecto): `fetch` entrega el pedido a la fuente de mentira sin sockets.
 *   La usa el arnés, que no puede importar `node:http` (regla 5 de `check-deps`).
 * - Una que da quien prueba (`transport`): por ejemplo, la puerta a la red de verdad delante de
 *   un servidor local, que recorre la revisión de destinos, las cabeceras y la lectura real.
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

/** Los nombres de las cuentas de la fuente de mentira. */
export const SIMULATED_EMAILS = {
  reader: "lectora@proyecto-de-prueba.cuentas.test",
  writer: "editora@proyecto-de-prueba.cuentas.test",
  /** Lee todo y escribe solo en una tabla, que no es la primera que lista la fuente. */
  partial: "editora-parcial@proyecto-de-prueba.cuentas.test",
  nobody: "sin-permiso@proyecto-de-prueba.cuentas.test",
} as const;

/** La tabla en que escribe la cuenta `partial`: la de los valores maliciosos de la suite. */
export const PARTIAL_WRITER_TABLE = "hostil";

/** Por qué la fuente no admite los nombres raros de la suite. Queda en el informe. */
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

/** El tipo de la fuente de una columna. Un instante (con `Z`) es TIMESTAMP; una hora de reloj, no. */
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

/** La tabla que tarda: cien filas y un trabajo que sigue corriendo diez segundos. */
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

/** Por dónde llega el conector a la fuente de mentira. */
export interface SimulatedTransport {
  readonly network: ConnectorNetwork;
  /** La dirección de la API y la de la ficha de acceso, como las escribe la persona. */
  readonly apiUrl: string;
  readonly tokenUrl: string;
  /** Direcciones donde no atiende nadie. */
  readonly unreachableApiUrl: string;
  readonly unreachableTokenUrl: string;
  stop(): Promise<void>;
}

/** Arma la red para una fuente. */
export type TransportFactory = (source: SimulatedSource) => Promise<SimulatedTransport>;

/** Espera una respuesta, pero la deja de esperar si se cancela. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined) {
  // Si nadie llega a esperar el trabajo después de cancelar, que no quede sin dueño.
  work.catch(() => undefined);
  if (!signal) return work;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

/** La red del proceso: nombres de mentira que llegan a la fuente, y uno donde no hay nadie. */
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
  /** Una cuenta que lee. */
  readonly config: FieldValues;
  /** Los mismos datos, con una llave que la fuente no conoce. */
  readonly wrongCredential: FieldValues;
  readonly unreachable: FieldValues;
  readonly noReadPermission: FieldValues;
  readonly writer: FieldValues;
  /** Una cuenta que escribe solo en una tabla que no es la primera. */
  readonly partialWriter: FieldValues;
  /** Los datos de una cuenta con su llave, por si la prueba necesita otros. */
  configFor(email: string, privateKeyPem: string, extra?: FieldValues): FieldValues;
  /** Los textos que no pueden aparecer en ningún error, registro ni resultado. */
  readonly secrets: readonly string[];
  /** Dónde quedó una tabla de la suite, o `undefined` si la fuente no la admite. */
  pathOf(key: FixtureTableKey): readonly string[] | undefined;
  /** La consulta que tarda: sirve para cortar a medio camino. */
  readonly slowSql: string;
  stop(): Promise<void>;
}

export interface SimulationOptions {
  readonly transport?: TransportFactory;
  readonly access?: Partial<Record<keyof typeof SIMULATED_EMAILS, SimAccess>>;
  readonly tokenSeconds?: number;
  readonly now?: () => number;
  /** Cuántos bytes dice la fuente que lee cada tabla (por nombre). */
  readonly scanBytes?: Readonly<Record<string, number>>;
  /** Cuántos bytes dice el ensayo de cada tabla, si no es lo que se lee (por nombre). */
  readonly dryRunBytes?: Readonly<Record<string, number>>;
  /** Dónde corren los trabajos de la fuente de mentira (por defecto, `US`). */
  readonly location?: string;
  /** Lo que la fuente dice que es cada consulta, en vez de lo que diría (`null`: no lo dice). */
  readonly statementTypeOf?: (sql: string) => string | null | undefined;
  /** Tablas vacías de más, en otro conjunto de datos, para probar con una fuente grande. */
  readonly extraTables?: number;
  /** Sin la tabla lenta: con unos datos sin tablas, la fuente queda vacía. */
  readonly withoutSlowTable?: boolean;
  /** En qué tablas escribe la cuenta `partial` (por nombre). Por defecto, en una sola. */
  readonly partialWrites?: readonly string[];
  /** Tablas por las que la fuente no deja preguntar los permisos (por nombre). */
  readonly permissionCheckDenied?: readonly string[];
}

/** El conjunto de datos de las tablas de más, y cómo se llama cada una. */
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
