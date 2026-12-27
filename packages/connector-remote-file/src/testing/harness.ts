/**
 * Cómo se prueba el conector de archivo remoto con la suite de conformidad: contra una fuente de
 * mentira por proveedor, que se levanta en un puerto libre y se alcanza por la puerta a la red de
 * verdad. Las tablas de la suite se escriben como archivos CSV (con el mismo armador que usa el
 * conector de archivos) y se leen de vuelta por el conector:
 *
 *   pnpm conformance packages/connector-remote-file/src/testing/harness.ts#remoteFileHarness
 *
 * `remoteFileHarness` es el del almacén de objetos, el que corre `pnpm conformance:connectors`;
 * `linkHarness` es el del enlace a una carpeta y `driveHarness` el de la carpeta en la nube.
 * `conformance.test.ts` corre los tres.
 *
 * Los tipos que un archivo no distingue (decimales que son `float`, JSON y binarios) se corrigen
 * con `typeOverrides`, como en el conector de archivos.
 *
 * Lo que cada fuente no puede dar, y el informe lo dice:
 * - Con un enlace no hay "una cuenta que entra y no puede leer": quien tiene el enlace lee el
 *   archivo. `noReadPermission` falta, y la suite lo salta con esa razón.
 * - `writer` y `partialWriter`: ni el enlace ni el almacén dejan saber si la credencial puede
 *   escribir sin intentarlo, así que con ellos la prueba dice siempre `unknown`. La suite comprueba
 *   que no diga `not_detected` con una credencial que sí puede. La carpeta en la nube sí lo dice:
 *   con ella, las dos cuentas que pueden editar dan `detected`.
 */
import type { CommonType } from "@mixto/connectors";
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
  FixtureRead,
  FixtureTable,
  FixtureTableKey,
} from "@mixto/connectors/conformance";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { csvText } from "@mixto/source-kit/testing/csv-text";
import { createRemoteFileConnector } from "../connector";
import { DRIVE_ID } from "../providers/drive";
import { S3_ID } from "../providers/s3";
import {
  type SimDriveAccount,
  type SimDriveFile,
  type SimulatedDrive,
  startSimulatedDrive,
} from "./simulated-drive";
import { type SimulatedLinks, startSimulatedLinks } from "./simulated-links";
import { type SimStoreKey, type SimulatedStore, startSimulatedStore } from "./simulated-store";

/** Lo que el archivo no dice de sí mismo, en la tabla de tipos. */
export const TYPE_OVERRIDES: Readonly<Record<string, CommonType>> = {
  flotante: "float",
  documento: "json",
  binario: "binary",
};

/** Lo que guardaba la versión 1: un enlace y las opciones de un archivo de texto. Vale tal cual. */
const STORED_V1 = {
  config: { provider: "link", link: "https://archivos.example/compartido/", allowPlainHttp: false },
  resource: { file: "ventas.csv", format: "auto", delimiter: "semicolon", header: true },
};

/** Lo que guardaba la versión 2: la marca decimal elegida y sin orden de fechas. */
const STORED_V2 = {
  config: STORED_V1.config,
  resource: { ...STORED_V1.resource, decimalSeparator: "comma" },
};

/** Lo que guardaba la versión 3: la marca y el orden en automático. Vale tal cual. */
const STORED_V3 = {
  config: STORED_V1.config,
  resource: { ...STORED_V1.resource, decimalSeparator: "auto", dateOrder: "auto" },
};

/** Un puerto donde no atiende nadie. */
const NOBODY_PORT = 1;
/** El archivo lento: una fila cada 50 ms, cinco segundos en total. */
const SLOW_ROWS = 100;
const SLOW_DELAY_MS = 50;
export const SLOW_FILE = "lento.csv";

const encoder = new TextEncoder();

/** El nombre del archivo de cada tabla de la suite. */
export function fileNameOf(key: FixtureTableKey): string {
  return `${key}.csv`;
}

function csvOf(table: FixtureTable): string {
  return csvText(
    table.columns.map((column) => column.name),
    table.rows,
  );
}

function slowBytes(): Uint8Array {
  const lines = ["id"];
  for (let index = 1; index <= SLOW_ROWS; index += 1) lines.push(String(index));
  return encoder.encode(`${lines.join("\n")}\n`);
}

/** Cómo se lee cada tabla: su archivo, con los encabezados en la primera fila. */
function tableRead(key: FixtureTableKey): FixtureRead {
  const options = { file: fileNameOf(key), format: "auto", header: true };
  return key === "types" ? { options, typeOverrides: TYPE_OVERRIDES } : { options };
}

function commonSource(
  fixture: ConformanceFixture,
): Pick<ConformanceSource, "path" | "read" | "missingRead" | "slow"> {
  const keys = new Set(fixture.tables.map((table) => table.key));
  return {
    // Sin catálogo, lo que se lee lo dicen las opciones: aquí la tabla cuenta como su archivo.
    path: (key) => (keys.has(key) ? [fileNameOf(key)] : undefined),
    read: tableRead,
    // Un archivo que no está en la carpeta: `configuration`. La marca va en el nombre.
    missingRead: (marker) => ({ options: { file: `${marker}.csv`, header: true } }),
    slow: {
      read: { options: { file: SLOW_FILE, header: true }, typeOverrides: { id: "integer" } },
    },
  };
}

// ── Almacén de objetos ───────────────────────────────────────────────────────────────────────

/**
 * Cómo se nombran el almacén de objetos y la carpeta en la nube en el campo `provider`. Para que
 * las pruebas de la app los elijan sin nombrar el proveedor.
 */
export const STORE_PROVIDER = S3_ID;
export const CLOUD_FOLDER_PROVIDER = DRIVE_ID;

/** La carpeta del contenedor donde se cargan las tablas. */
export const STORE_PREFIX = "suite/datos";
export const STORE_BUCKET = "contenedor-de-prueba";
export const STORE_REGION = "region-inventada-1";

/** Las llaves del almacén de prueba, todas inventadas. */
export interface StoreAccounts {
  /** Lee y lista la carpeta de la suite. */
  readonly reader: SimStoreKey;
  /** Solo lee (`s3:GetObject`), sin listar: el permiso mínimo. */
  readonly getOnly: SimStoreKey;
  /** Es una llave que el almacén conoce, pero no puede leer la carpeta de la suite. */
  readonly outsider: SimStoreKey;
  /** Lee la carpeta y además podría escribir en ella. */
  readonly writer: SimStoreKey;
  /** Lee la carpeta y podría escribir en otra. */
  readonly partialWriter: SimStoreKey;
}

function storeAccounts(store: SimulatedStore): StoreAccounts {
  const folder = `${STORE_PREFIX}/`;
  const key = (id: string, read: string[], list: string[], write: string[] = []) =>
    store.addKey({
      accessKeyId: id,
      secretAccessKey: `secreto-inventado-${id.toLowerCase()}-0123456789`,
      read,
      list,
      write,
    });
  return {
    reader: key("LLAVELECTORA0001", [folder], [folder]),
    getOnly: key("LLAVESOLOLEER002", [folder], []),
    outsider: key("LLAVEAJENA000003", ["otra-carpeta/"], ["otra-carpeta/"]),
    writer: key("LLAVEESCRIBE0004", [folder], [folder], [folder]),
    partialWriter: key("LLAVEPARCIAL0005", [folder], [folder], ["otra-carpeta/"]),
  };
}

/** Los datos de una conexión con el almacén simulado, con la llave que se diga. */
export function storeConfig(store: SimulatedStore, key: SimStoreKey) {
  return {
    provider: STORE_PROVIDER,
    endpoint: store.endpoint,
    region: store.region,
    bucket: store.bucket,
    prefix: STORE_PREFIX,
    addressing: "path",
    accessKeyId: key.accessKeyId,
    secretAccessKey: key.secretAccessKey,
    testFile: fileNameOf("types"),
    // El almacén de mentira habla http en esta máquina.
    allowPlainHttp: true,
  } as const;
}

async function startStoreSource(
  fixture: ConformanceFixture,
  observe: ((store: SimulatedStore, accounts: StoreAccounts) => void) | undefined,
): Promise<ConformanceSource> {
  const store = await startSimulatedStore({ bucket: STORE_BUCKET, region: STORE_REGION });
  for (const table of fixture.tables) {
    store.put(`${STORE_PREFIX}/${fileNameOf(table.key)}`, csvOf(table));
  }
  store.put(`${STORE_PREFIX}/${SLOW_FILE}`, {
    bytes: slowBytes(),
    chunkBytes: 4,
    delayMs: SLOW_DELAY_MS,
  });
  const accounts = storeAccounts(store);
  observe?.(store, accounts);
  const config = storeConfig(store, accounts.reader);
  return {
    // La puerta de verdad, con la regla por defecto: esta máquina se alcanza, los metadatos no.
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    // La llave existe, pero con otro secreto: la firma no coincide.
    wrongCredential: {
      ...config,
      secretAccessKey: "secreto-equivocado-que-no-firma-bien",
    },
    unreachable: { ...config, endpoint: `http://127.0.0.1:${NOBODY_PORT}` },
    noReadPermission: storeConfig(store, accounts.outsider),
    writer: storeConfig(store, accounts.writer),
    partialWriter: storeConfig(store, accounts.partialWriter),
    ...commonSource(fixture),
    activeWork: async () => store.stats.inFlight,
    stop: () => store.close(),
  };
}

/**
 * El arnés del conector con el almacén de objetos. `observe` recibe el almacén simulado y sus
 * llaves cuando se levanta, para que una prueba mire qué se pidió.
 */
export function remoteFileHarness(
  observe?: (store: SimulatedStore, accounts: StoreAccounts) => void,
): ConformanceHarness {
  return {
    connector: createRemoteFileConnector(),
    start: (fixture) => startStoreSource(fixture, observe),
    storedExamples: { 1: STORED_V1, 2: STORED_V2, 3: STORED_V3 },
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}

// ── Enlace a una carpeta ─────────────────────────────────────────────────────────────────────

/** Los datos de una conexión con un enlace a la carpeta del servidor simulado. */
export function linkConfig(links: SimulatedLinks, key?: string) {
  return {
    provider: "link",
    link: links.folderLink(key),
    testFile: fileNameOf("types"),
    // El servidor de mentira habla http en esta máquina.
    allowPlainHttp: true,
  } as const;
}

async function startLinkSource(
  fixture: ConformanceFixture,
  observe: ((links: SimulatedLinks) => void) | undefined,
): Promise<ConformanceSource> {
  const links = await startSimulatedLinks();
  for (const table of fixture.tables) links.put(fileNameOf(table.key), csvOf(table));
  links.put(SLOW_FILE, { bytes: slowBytes(), chunkBytes: 4, delayMs: SLOW_DELAY_MS });
  observe?.(links);
  const config = linkConfig(links);
  return {
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    // Un enlace con otra clave: el servidor no lo acepta.
    wrongCredential: linkConfig(links, "clave-que-no-es-la-del-enlace"),
    unreachable: { ...config, link: `http://127.0.0.1:${NOBODY_PORT}/compartido/x/` },
    writer: config,
    partialWriter: config,
    ...commonSource(fixture),
    activeWork: async () => links.stats.inFlight,
    stop: () => links.close(),
  };
}

/** El arnés del conector con un enlace a una carpeta. */
export function linkHarness(observe?: (links: SimulatedLinks) => void): ConformanceHarness {
  return {
    connector: createRemoteFileConnector(),
    start: (fixture) => startLinkSource(fixture, observe),
    storedExamples: { 1: STORED_V1, 2: STORED_V2, 3: STORED_V3 },
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}

// ── Carpeta en la nube ───────────────────────────────────────────────────────────────────────

/** Las cuentas de servicio de la carpeta de prueba, todas inventadas. */
export interface DriveAccounts {
  /** La carpeta de la suite se le compartió como lectora. */
  readonly reader: SimDriveAccount;
  /** Existe, pero no se le compartió nada. */
  readonly outsider: SimDriveAccount;
  /** La carpeta de la suite se le compartió como editora. */
  readonly writer: SimDriveAccount;
  /** Lectora de la carpeta de la suite, y editora de un archivo de otra carpeta. */
  readonly partialWriter: SimDriveAccount;
}

/** Los datos de una conexión con la carpeta simulada, con la cuenta que se diga. */
export function driveConfig(drive: SimulatedDrive, folder: SimDriveFile, account: SimDriveAccount) {
  return {
    provider: CLOUD_FOLDER_PROVIDER,
    credentials: account.credentials,
    folder: folder.id,
    apiUrl: drive.apiUrl,
    tokenUrl: drive.tokenUrl,
    testFile: fileNameOf("types"),
    // El proveedor de mentira habla http en esta máquina.
    allowPlainHttp: true,
  } as const;
}

/** La llave de una cuenta con la de otra: la firma no es de la cuenta que dice ser. */
function withKeyOf(account: SimDriveAccount, other: SimDriveAccount): string {
  const own = JSON.parse(account.credentials) as Record<string, unknown>;
  const theirs = JSON.parse(other.credentials) as Record<string, unknown>;
  return JSON.stringify({ ...own, private_key: theirs.private_key });
}

async function startDriveSource(
  fixture: ConformanceFixture,
  observe:
    | ((drive: SimulatedDrive, folder: SimDriveFile, accounts: DriveAccounts) => void)
    | undefined,
): Promise<ConformanceSource> {
  const drive = await startSimulatedDrive();
  const folder = drive.addFolder("Suite");
  for (const table of fixture.tables) drive.addFile(folder.id, fileNameOf(table.key), csvOf(table));
  drive.addFile(folder.id, SLOW_FILE, slowBytes(), { chunkBytes: 4, delayMs: SLOW_DELAY_MS });
  const accounts: DriveAccounts = {
    reader: drive.addAccount("lectora"),
    outsider: drive.addAccount("ajena"),
    writer: drive.addAccount("editora"),
    partialWriter: drive.addAccount("editora-parcial"),
  };
  drive.share(folder, accounts.reader, "reader");
  drive.share(folder, accounts.writer, "writer");
  drive.share(folder, accounts.partialWriter, "reader");
  const other = drive.addFolder("Otra");
  drive.share(drive.addFile(other.id, "notas.csv", "id\n1\n"), accounts.partialWriter, "writer");
  observe?.(drive, folder, accounts);
  const config = driveConfig(drive, folder, accounts.reader);
  const nobody = `http://127.0.0.1:${NOBODY_PORT}`;
  return {
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    wrongCredential: { ...config, credentials: withKeyOf(accounts.reader, accounts.outsider) },
    unreachable: { ...config, apiUrl: nobody, tokenUrl: `${nobody}/oauth2/token` },
    noReadPermission: driveConfig(drive, folder, accounts.outsider),
    writer: driveConfig(drive, folder, accounts.writer),
    partialWriter: driveConfig(drive, folder, accounts.partialWriter),
    ...commonSource(fixture),
    activeWork: async () => drive.stats.inFlight,
    stop: () => drive.close(),
  };
}

/**
 * El arnés del conector con la carpeta en la nube. `observe` recibe el proveedor simulado, la
 * carpeta y las cuentas cuando se levanta, para que una prueba mire qué se pidió.
 */
export function driveHarness(
  observe?: (drive: SimulatedDrive, folder: SimDriveFile, accounts: DriveAccounts) => void,
): ConformanceHarness {
  return {
    connector: createRemoteFileConnector(),
    start: (fixture) => startDriveSource(fixture, observe),
    storedExamples: { 1: STORED_V1, 2: STORED_V2, 3: STORED_V3 },
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}
