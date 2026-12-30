/**
 * A fake source that lives in memory, with the minimum of a real source: an address, accounts with
 * different permissions and tables with rows. It serves to test the connector without a real
 * source, and it is what the conformance suite uses while you do not write yours (in a real
 * connector, here goes a source you raise: a container, a local server, a function that simulates
 * the service).
 *
 * The sample data is put by the suite and is made up.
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
  /** It can write everything. */
  readonly canWrite: boolean;
  /** The tables it can write on even if it cannot write everything, by their path. */
  readonly writableTables?: readonly (readonly string[])[];
}

export interface FakeTable {
  readonly path: readonly string[];
  readonly columns: readonly ColumnInfo[];
  /** The rows as the library of a source would deliver them: not yet converted. */
  readonly rows: readonly (readonly unknown[])[];
  /** Pause before each row, to have something that takes long and can be cancelled. */
  readonly rowDelayMs?: number;
}

export interface FakeSource {
  readonly address: string;
  readonly port: number;
  readonly accounts: readonly FakeAccount[];
  readonly tables: readonly FakeTable[];
  /** How many reads the source is delivering right now. */
  running: number;
}

/** Waits, and stops waiting as soon as the call is cancelled. */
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

/** The fake driver: it reaches the sources in memory through the context's network. */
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
          // Look at everything the account can write, not only the first table: `not_detected` is a
          // complete check. If your source lets you look at only a part, return `unknown`.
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
