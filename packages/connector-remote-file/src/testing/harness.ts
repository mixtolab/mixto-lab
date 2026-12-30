/**
 * How the remote file connector is tested with the conformance suite: against one fake source per
 * provider, raised on a free port and reached through the real network gateway. The suite tables
 * are written as CSV files (with the same builder the file connector uses) and read back through
 * the connector:
 *
 *   pnpm conformance packages/connector-remote-file/src/testing/harness.ts#remoteFileHarness
 *
 * `remoteFileHarness` is the object store one, the one `pnpm conformance:connectors` runs;
 * `linkHarness` is that of the link to a folder and `driveHarness` that of the cloud folder.
 * `conformance.test.ts` runs all three.
 *
 * The types a file does not distinguish (decimals that are `float`, JSON and binaries) are
 * corrected with `typeOverrides`, as in the file connector.
 *
 * What each source cannot give, and the report says so:
 * - With a link there is no "account that signs in and cannot read": whoever has the link reads the
 *   file. `noReadPermission` is missing, and the suite skips it with that reason.
 * - `writer` and `partialWriter`: neither the link nor the store lets one know whether the
 *   credential can
 *   write without trying, so with them the test always says `unknown`. The suite checks
 *   that it does not say `not_detected` with a credential that can. The cloud folder does say it:
 *   with it, both accounts that can edit give `detected`.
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

/** What the file does not say of itself, in the type table. */
export const TYPE_OVERRIDES: Readonly<Record<string, CommonType>> = {
  flotante: "float",
  documento: "json",
  binario: "binary",
};

/** What version 1 saved: a link and the options of a text file. Valid as it is. */
const STORED_V1 = {
  config: { provider: "link", link: "https://archivos.example/compartido/", allowPlainHttp: false },
  resource: { file: "ventas.csv", format: "auto", delimiter: "semicolon", header: true },
};

/** What version 2 saved: the chosen decimal mark and no date order. */
const STORED_V2 = {
  config: STORED_V1.config,
  resource: { ...STORED_V1.resource, decimalSeparator: "comma" },
};

/** What version 3 saved: the mark and the order on automatic. Valid as it is. */
const STORED_V3 = {
  config: STORED_V1.config,
  resource: { ...STORED_V1.resource, decimalSeparator: "auto", dateOrder: "auto" },
};

/** A port where nobody answers. */
const NOBODY_PORT = 1;
/** The slow file: a row every 50 ms, five seconds in total. */
const SLOW_ROWS = 100;
const SLOW_DELAY_MS = 50;
export const SLOW_FILE = "lento.csv";

const encoder = new TextEncoder();

/** The file name of each table of the suite. */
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

/** How each table is read: its file, with the headers in the first row. */
function tableRead(key: FixtureTableKey): FixtureRead {
  const options = { file: fileNameOf(key), format: "auto", header: true };
  return key === "types" ? { options, typeOverrides: TYPE_OVERRIDES } : { options };
}

function commonSource(
  fixture: ConformanceFixture,
): Pick<ConformanceSource, "path" | "read" | "missingRead" | "slow"> {
  const keys = new Set(fixture.tables.map((table) => table.key));
  return {
    // Without a catalog, what is read is said by the options: here the table counts as its file.
    path: (key) => (keys.has(key) ? [fileNameOf(key)] : undefined),
    read: tableRead,
    // A file that is not in the folder: `configuration`. The mark goes in the name.
    missingRead: (marker) => ({ options: { file: `${marker}.csv`, header: true } }),
    slow: {
      read: { options: { file: SLOW_FILE, header: true }, typeOverrides: { id: "integer" } },
    },
  };
}

// ── Object store ─────────────────────────────────────────────────────────────────────────────

/**
 * How the object store and the cloud folder are named in the `provider` field. So the app tests
 * choose them without naming the provider.
 */
export const STORE_PROVIDER = S3_ID;
export const CLOUD_FOLDER_PROVIDER = DRIVE_ID;

/** The container folder where the tables are loaded. */
export const STORE_PREFIX = "suite/datos";
export const STORE_BUCKET = "contenedor-de-prueba";
export const STORE_REGION = "region-inventada-1";

/** The keys of the test store, all made up. */
export interface StoreAccounts {
  /** It reads and lists the suite folder. */
  readonly reader: SimStoreKey;
  /** It only reads (`s3:GetObject`), without listing: the minimum permission. */
  readonly getOnly: SimStoreKey;
  /** It is a key the store knows, but it cannot read the suite folder. */
  readonly outsider: SimStoreKey;
  /** It reads the folder and could also write in it. */
  readonly writer: SimStoreKey;
  /** It reads the folder and could write in another. */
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

/** The data of a connection with the simulated store, with the key said. */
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
    // The fake store speaks http on this machine.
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
    // The real gateway, with the default rule: this machine is reached, the metadata is not.
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
    config,
    // The key exists, but with another secret: the signature does not match.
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
 * The connector's harness with the object store. `observe` receives the simulated store and its
 * keys when it is raised, so a test looks at what was asked.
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

// ── Link to a folder ─────────────────────────────────────────────────────────────────────────

/** The data of a connection with a link to the simulated server's folder. */
export function linkConfig(links: SimulatedLinks, key?: string) {
  return {
    provider: "link",
    link: links.folderLink(key),
    testFile: fileNameOf("types"),
    // The fake server speaks http on this machine.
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
    // A link with another key: the server does not accept it.
    wrongCredential: linkConfig(links, "clave-que-no-es-la-del-enlace"),
    unreachable: { ...config, link: `http://127.0.0.1:${NOBODY_PORT}/compartido/x/` },
    writer: config,
    partialWriter: config,
    ...commonSource(fixture),
    activeWork: async () => links.stats.inFlight,
    stop: () => links.close(),
  };
}

/** The connector's harness with a link to a folder. */
export function linkHarness(observe?: (links: SimulatedLinks) => void): ConformanceHarness {
  return {
    connector: createRemoteFileConnector(),
    start: (fixture) => startLinkSource(fixture, observe),
    storedExamples: { 1: STORED_V1, 2: STORED_V2, 3: STORED_V3 },
    abortWithinMs: 1000,
    checkTimeoutMs: 30_000,
  };
}

// ── Cloud folder ─────────────────────────────────────────────────────────────────────────────

/** The service accounts of the test folder, all made up. */
export interface DriveAccounts {
  /** The suite folder was shared with it as reader. */
  readonly reader: SimDriveAccount;
  /** It exists, but nothing was shared with it. */
  readonly outsider: SimDriveAccount;
  /** The suite folder was shared with it as editor. */
  readonly writer: SimDriveAccount;
  /** Reader of the suite folder, and editor of a file of another folder. */
  readonly partialWriter: SimDriveAccount;
}

/** The data of a connection with the simulated folder, with the account said. */
export function driveConfig(drive: SimulatedDrive, folder: SimDriveFile, account: SimDriveAccount) {
  return {
    provider: CLOUD_FOLDER_PROVIDER,
    credentials: account.credentials,
    folder: folder.id,
    apiUrl: drive.apiUrl,
    tokenUrl: drive.tokenUrl,
    testFile: fileNameOf("types"),
    // The fake provider speaks http on this machine.
    allowPlainHttp: true,
  } as const;
}

/** The key of one account with another's: the signature is not of the account it says it is. */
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
 * The connector's harness with the cloud folder. `observe` receives the simulated provider, the
 * folder and the accounts when it is raised, so a test looks at what was asked.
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
