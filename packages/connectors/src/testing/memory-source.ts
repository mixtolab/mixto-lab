/**
 * Una fuente de datos de mentira que vive en memoria. Tiene lo mínimo de una fuente real:
 * una dirección, cuentas con permisos distintos, tablas con columnas y filas, y trabajos que
 * se lanzan y se recogen después. Los conectores de mentira hablan con ella.
 *
 * Los datos de ejemplo son inventados.
 */
import { SourceError } from "../errors";
import type { ColumnInfo } from "../values";

export interface MemoryAccount {
  readonly user: string;
  readonly password: string;
  readonly canRead: boolean;
  /** Puede escribir en todo. */
  readonly canWrite: boolean;
  /** Las tablas en que puede escribir aunque no pueda escribir en todo, por su ruta. */
  readonly writableTables?: readonly (readonly string[])[];
}

/** Dice si la cuenta puede escribir en algo: en todo, o en alguna tabla. */
export function canWriteSomewhere(account: MemoryAccount): boolean {
  return account.canWrite || (account.writableTables?.length ?? 0) > 0;
}

export interface MemoryTable {
  readonly path: readonly string[];
  readonly kind?: "table" | "view";
  readonly description?: string;
  readonly columns: readonly ColumnInfo[];
  /** Las filas como las entregaría la librería de una fuente: todavía sin convertir. */
  readonly rows: readonly (readonly unknown[])[];
  /** Pausa antes de cada lote de esta tabla. Sin ella, vale la de la fuente. */
  readonly batchDelayMs?: number;
}

export interface MemorySourceOptions {
  /** La dirección en que la fuente atiende. */
  readonly address: string;
  readonly port: number;
  readonly accounts: readonly MemoryAccount[];
  readonly tables: readonly MemoryTable[];
  /** Pausa antes de cada lote, para probar la cancelación y el tiempo máximo. */
  readonly batchDelayMs?: number;
  /** Cuántas veces hay que preguntar por un trabajo antes de que termine. */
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

/** Lo que la fuente hizo, para que una prueba lo pueda mirar. */
export interface MemoryActivity {
  openSessions: number;
  queries: number;
  cancelled: number;
  /** Lecturas que la fuente está entregando en este momento. */
  running: number;
}

export interface MemorySource {
  readonly options: MemorySourceOptions;
  readonly activity: MemoryActivity;
  /** La cuenta con ese usuario y contraseña. Lanza `authentication` si no existe. */
  signIn(user: string, password: string): MemoryAccount;
  /** La tabla con esa ruta exacta, o `undefined`. */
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

/** La fuente que atiende en esa dirección. Si no hay ninguna, la conexión se rechaza. */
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
 * Espera, y deja de esperar apenas se cancela el llamado. Al cancelar falla con el motivo de la
 * señal: no es un error de la fuente, y quien canceló ya sabe por qué.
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

// ── Datos de ejemplo ───────────────────────────────────────────────────────────────────

export const SAMPLE_ADDRESS = "10.20.30.40";
export const SAMPLE_HOST = "datos.ejemplo.test";
export const SAMPLE_PORT = 7000;

/** Una contraseña de prueba reconocible, para comprobar que no aparece donde no debe. */
export const SAMPLE_PASSWORD = "clave-de-prueba-7f3a";

/** Una tabla con una columna de cada tipo común y los casos que suelen fallar. */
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
      // Un número que no cabe exacto en un número de máquina.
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

/** Una fuente lista para probar: dos tablas y tres cuentas con permisos distintos. */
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
