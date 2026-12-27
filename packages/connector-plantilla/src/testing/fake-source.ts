/**
 * Una fuente de mentira que vive en memoria, con lo mínimo de una fuente real: una dirección,
 * cuentas con permisos distintos y tablas con filas. Sirve para probar el conector sin una fuente
 * de verdad, y es lo que la suite de conformidad usa mientras no escribas la tuya (en un conector
 * de verdad, aquí va una fuente que levantas tú: un contenedor, un servidor local, una función
 * que simula el servicio).
 *
 * Los datos de ejemplo los pone la suite y son inventados.
 */
import {
  type CallOptions,
  type CatalogResource,
  type ColumnInfo,
  createRowEncoder,
  type NetworkEndpoint,
  type Row,
  SourceError,
} from "@mixto/connectors";
import type { Connection, NetworkDriver, Scan, SourceLink } from "../source";

export interface FakeAccount {
  readonly user: string;
  readonly password: string;
  readonly canRead: boolean;
  /** Puede escribir en todo. */
  readonly canWrite: boolean;
  /** Las tablas en que puede escribir aunque no pueda escribir en todo, por su ruta. */
  readonly writableTables?: readonly (readonly string[])[];
}

export interface FakeTable {
  readonly path: readonly string[];
  readonly columns: readonly ColumnInfo[];
  /** Las filas como las entregaría la librería de una fuente: todavía sin convertir. */
  readonly rows: readonly (readonly unknown[])[];
  /** Pausa antes de cada fila, para tener algo que tarda y se puede cancelar. */
  readonly rowDelayMs?: number;
}

export interface FakeSource {
  readonly address: string;
  readonly port: number;
  readonly accounts: readonly FakeAccount[];
  readonly tables: readonly FakeTable[];
  /** Cuántas lecturas está entregando la fuente en este momento. */
  running: number;
}

/** Espera, y deja de esperar apenas se cancela el llamado. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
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

function permissionDenied(user: string): SourceError {
  return new SourceError("permission", "The credential is not allowed to read", {
    sourceMessage: `permission denied for user "${user}"`,
  });
}

/** El driver de mentira: llega a las fuentes en memoria por la red del contexto. */
export function createFakeDriver(sources: readonly FakeSource[]): NetworkDriver {
  return {
    resolve: (config, context) =>
      context.network.endpoint({ host: config.host, port: config.port }),

    async connect(endpoint: NetworkEndpoint, config: Connection): Promise<SourceLink> {
      const source = sources.find((s) => s.address === endpoint.host && s.port === endpoint.port);
      if (!source) {
        throw new SourceError("unavailable", "Could not connect to the source", {
          sourceMessage: `connection refused at port ${endpoint.port}`,
        });
      }
      let account: FakeAccount | undefined;
      const signedIn = (): FakeAccount => {
        if (!account) throw new SourceError("authentication", "Not signed in");
        return account;
      };
      return {
        async authenticate() {
          account = source.accounts.find(
            (a) => a.user === config.user && a.password === config.password,
          );
          if (!account) {
            throw new SourceError("authentication", "The source rejected the credential", {
              sourceMessage: `password authentication failed for user "${config.user}"`,
            });
          }
        },
        async checkRead() {
          const current = signedIn();
          if (!current.canRead) throw permissionDenied(current.user);
        },
        async detectWrite() {
          // Mira todo lo que la cuenta puede escribir, no solo la primera tabla: `not_detected`
          // es una revisión completa. Si tu fuente deja mirar solo una parte, devuelve `unknown`.
          const current = signedIn();
          const somewhere = current.canWrite || (current.writableTables?.length ?? 0) > 0;
          return somewhere ? "detected" : "not_detected";
        },
        version: () => "fake 1.0",
        async catalog(max) {
          const resources: CatalogResource[] = source.tables.slice(0, max).map((table) => ({
            path: table.path,
            kind: "table",
            columns: table.columns,
          }));
          return { resources, truncated: source.tables.length > max };
        },
        async scan(path: readonly string[], call: CallOptions): Promise<Scan> {
          const table = source.tables.find(
            (t) => t.path.length === path.length && t.path.every((part, i) => part === path[i]),
          );
          if (!table) {
            throw new SourceError("configuration", "That resource does not exist in the source", {
              sourceMessage: `relation ${path.join(".")} does not exist`,
            });
          }
          const encode = createRowEncoder(table.columns);
          const { rows: raws, rowDelayMs } = table;
          const live: FakeSource = source;
          async function* rows(): AsyncGenerator<Row> {
            live.running += 1;
            try {
              for (const raw of raws) {
                if (rowDelayMs) await pause(rowDelayMs, call.signal);
                call.signal.throwIfAborted();
                yield encode(raw);
              }
            } finally {
              live.running -= 1;
            }
          }
          return { columns: table.columns, rows: rows() };
        },
        async close() {},
      };
    },
  };
}
