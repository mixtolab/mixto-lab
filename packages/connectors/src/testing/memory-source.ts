/**
 * A fake data source that lives in memory. It has the minimum of a real source: an address,
 * accounts with different permissions, tables with columns and rows, and jobs that are launched and
 * collected later. The fake connectors talk to it.
 *
 * The sample data is made up.
 */
import { SourceError } from "../errors";
import type { ColumnInfo } from "../values";

export interface MemoryAccount {
  readonly user: string;
  readonly password: string;
  readonly canRead: boolean;
  /** It can write everything. */
  readonly canWrite: boolean;
  /** The tables it can write on even if it cannot write everything, by their path. */
  readonly writableTables?: readonly (readonly string[])[];
}

/** Says whether the account can write on something: everything, or some table. */
export function canWriteSomewhere(account: MemoryAccount): boolean {
  return account.canWrite || (account.writableTables?.length ?? 0) > 0;
}

export interface MemoryTable {
  readonly path: readonly string[];
  readonly kind?: "table" | "view";
  readonly description?: string;
  readonly columns: readonly ColumnInfo[];
  /** The rows as the library of a source would deliver them: not yet converted. */
  readonly rows: readonly (readonly unknown[])[];
  /** Pause before each batch of this table. Without it, the source's applies. */
  readonly batchDelayMs?: number;
}

export interface MemorySourceOptions {
  /** The address where the source answers. */
  readonly address: string;
  readonly port: number;
  readonly accounts: readonly MemoryAccount[];
  readonly tables: readonly MemoryTable[];
  /** Pause before each batch, to test cancellation and the maximum time. */
  readonly batchDelayMs?: number;
  /** How many times a job has to be asked about before it finishes. */
  readonly checksUntilDone?: number;
  readonly version?: string;
}

export interface MemoryJob {
  readonly id: string;
  readonly user: string;
  readonly table: MemoryTable;
  readonly rows: readonly (readonly unknown[])[];
  checksLeft: number;
  stopped: boolean;
}

/** What the source did, so a test can look at it. */
export interface MemoryActivity {
  openSessions: number;
  queries: number;
  cancelled: number;
  /** Reads the source is delivering right now. */
  running: number;
}

export interface MemorySource {
  readonly options: MemorySourceOptions;
  readonly activity: MemoryActivity;
  /** The account with that user and password. Throws `authentication` if it does not exist. */
  signIn(user: string, password: string): MemoryAccount;
  /** The table with that exact path, or `undefined`. */
  table(path: readonly string[]): MemoryTable | undefined;
  createJob(job: Omit<MemoryJob, "id" | "checksLeft" | "stopped">): MemoryJob;
  job(id: unknown): MemoryJob;
}

export function createMemorySource(options: MemorySourceOptions): MemorySource {
  const jobs = new Map<string, MemoryJob>();
  const activity: MemoryActivity = { openSessions: 0, queries: 0, cancelled: 0, running: 0 };

  return {
    options,
    activity,

    signIn(user, password) {
      const account = options.accounts.find((a) => a.user === user && a.password === password);
      if (!account) {
        throw new SourceError("authentication", "The source rejected the credential", {
          sourceMessage: `password authentication failed for user "${user}"`,
        });
      }
      return account;
    },

    table(path) {
      return options.tables.find(
        (table) =>
          table.path.length === path.length && table.path.every((part, i) => part === path[i]),
      );
    },

    createJob(job) {
      const id = `job-${jobs.size + 1}`;
      const created: MemoryJob = {
        ...job,
        id,
        checksLeft: options.checksUntilDone ?? 0,
        stopped: false,
      };
      jobs.set(id, created);
      return created;
    },

    job(id) {
      const found = typeof id === "string" ? jobs.get(id) : undefined;
      if (!found) throw new SourceError("unavailable", "The source no longer has that job");
      return found;
    },
  };
}

/** The source that answers at that address. If there is none, the connection is rejected. */
export function sourceAt(
  sources: readonly MemorySource[],
  address: string,
  port: number,
): MemorySource {
  const source = sources.find((s) => s.options.address === address && s.options.port === port);
  if (!source) {
    throw new SourceError("unavailable", "Could not connect to the source", {
      sourceMessage: `connection refused at port ${port}`,
    });
  }
  return source;
}

/**
 * Waits, and stops waiting as soon as the call is cancelled. On cancelling it fails with the
 * signal's reason: it is not a source error, and whoever cancelled already knows why.
 */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// ── Sample data ────────────────────────────────────────────────────────────────────────

export const SAMPLE_ADDRESS = "10.20.30.40";
export const SAMPLE_HOST = "datos.ejemplo.test";
export const SAMPLE_PORT = 7000;

/** A recognizable test password, to check that it does not appear where it must not. */
export const SAMPLE_PASSWORD = "clave-de-prueba-7f3a";

/** A table with a column of each common type and the cases that tend to fail. */
export const SAMPLE_ORDERS: MemoryTable = {
  path: ["tienda", "pedidos"],
  kind: "table",
  description: "Pedidos de una tienda inventada",
  columns: [
    { name: "id", type: "integer", sourceType: "bigint", nullable: false },
    { name: "cliente", type: "text", sourceType: "varchar(80)" },
    { name: "total", type: "decimal", sourceType: "numeric(38,10)" },
    { name: "peso", type: "float", sourceType: "double" },
    { name: "pagado", type: "boolean", sourceType: "boolean" },
    { name: "dia", type: "date", sourceType: "date" },
    { name: "creado", type: "datetime", sourceType: "timestamp with time zone" },
    { name: "hora", type: "time", sourceType: "time" },
    { name: "extra", type: "json", sourceType: "json" },
    { name: "firma", type: "binary", sourceType: "bytes" },
  ],
  rows: [
    [
      1n,
      "Ana Rojas",
      "1234.5600000000",
      2.5,
      true,
      "2031-03-04",
      "2031-03-04 10:15:30.250+02",
      "10:15:30",
      { canal: "web", cupones: ["A1"] },
      new Uint8Array([1, 2, 3]),
    ],
    [
      // A number that does not fit exactly in a machine number.
      9007199254740993n,
      "Íñigo Ñandú 東京 🧪",
      "-0.0000000001",
      Number.NaN,
      false,
      "2032-02-29",
      new Date("2032-02-29T23:59:59.000Z"),
      "23:59:59.5",
      [1, "dos", null],
      new Uint8Array([]),
    ],
    [3, null, null, null, null, null, null, null, null, null],
  ],
};

export const SAMPLE_CUSTOMERS: MemoryTable = {
  path: ["tienda", "clientes"],
  kind: "view",
  columns: [
    { name: "nombre", type: "text" },
    { name: "region", type: "text" },
    { name: "compras", type: "integer" },
  ],
  rows: [
    ["Ana Rojas", "norte", 12],
    ["Luis Peña", "sur", 3],
    ["Marta Gil", "norte", 7],
    ["O'Brien; --", "sur", 1],
    ["Zoe Vidal", "centro", 0],
  ],
};

/** A source ready to test: two tables and three accounts with different permissions. */
export function createSampleSource(overrides: Partial<MemorySourceOptions> = {}): MemorySource {
  return createMemorySource({
    address: SAMPLE_ADDRESS,
    port: SAMPLE_PORT,
    version: "memory 1.0",
    accounts: [
      { user: "lectora", password: SAMPLE_PASSWORD, canRead: true, canWrite: false },
      { user: "editora", password: SAMPLE_PASSWORD, canRead: true, canWrite: true },
      { user: "sin-permiso", password: SAMPLE_PASSWORD, canRead: false, canWrite: false },
    ],
    tables: [SAMPLE_ORDERS, SAMPLE_CUSTOMERS],
    ...overrides,
  });
}
