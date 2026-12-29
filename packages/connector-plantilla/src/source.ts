/**
 * The seam between the connector and your source. EVERYTHING that knows about the real source (its
 * protocol, its library, its errors) goes behind these two interfaces; the rest of the connector
 * (`connector.ts`) only meets the contract and does not change when you change source.
 *
 * What you do: write a real `SourceDriver` in `driver.ts`. What the conformance suite does
 * meanwhile: use the fake one of `testing/fake-source.ts`.
 */
import type {
  CallOptions,
  CatalogResource,
  ColumnInfo,
  ConfigOf,
  ConnectorContext,
  NetworkEndpoint,
  Row,
  WriteAccess,
} from "@mixto/connectors";
import type { PLANTILLA_MANIFEST } from "./manifest";

/**
 * The connection data, already validated against the manifest fields. The type comes from the
 * fields: if you change `config.fields`, the compiler marks where it is still to be followed.
 */
export type Connection = ConfigOf<typeof PLANTILLA_MANIFEST>;

/** The rows of a resource, already in the single form of each type (`createRowEncoder`). */
export interface Scan {
  readonly columns: readonly ColumnInfo[];
  /**
   * One row at a time. If `call.signal` fires, it stops delivering and throws (any error will do);
   * when reading stops early, it releases what it had taken at the source (`finally`).
   */
  readonly rows: AsyncIterable<Row>;
}

/**
 * An open connection to the source. Each method throws `SourceError` with the corresponding class.
 */
export interface SourceLink {
  /**
   * Presents the credential. A wrong credential is an `authentication` error. It is missing if the
   * source has no credential: the connection test does not report that step.
   */
  authenticate?(): Promise<void>;
  /** Checks that the credential can read. If not, `permission` error. */
  checkRead(): Promise<void>;
  /**
   * Finds out whether the credential can also write. `not_detected` is a complete check: say it
   * only if you looked at everything your source lets be looked at. If you looked at a part (one
   * table, the first hundred) or there is no way to know it, `unknown`.
   */
  detectWrite(): Promise<WriteAccess>;
  /** The version the source reports, to show it in the connection test. */
  version(): string | undefined;
  /** The source's resources, up to `max`. `truncated` warns if there were more. */
  catalog(max: number): Promise<{ resources: CatalogResource[]; truncated: boolean }>;
  /** Opens the read of a resource. A resource that does not exist is a `configuration` error. */
  scan(path: readonly string[], call: CallOptions): Promise<Scan>;
  /** Closes the connection. Calling it twice is not an error. */
  close(): Promise<void>;
}

/** How to reach a source over the network. The two steps are the first two of the connection test. */
export interface NetworkDriver {
  /** Finds out where to connect: always through `context.network.endpoint`, never on your own. */
  resolve(config: Connection, context: ConnectorContext): Promise<NetworkEndpoint>;
  /** Opens the connection, without presenting the credential yet. */
  connect(
    endpoint: NetworkEndpoint,
    config: Connection,
    context: ConnectorContext,
  ): Promise<SourceLink>;
}

/**
 * How to reach a local source, which does not go out to the network: a file on the server,
 * something embedded. There is no server to find, so the connection test does not report the
 * `resolve` step. Such a connector declares `local_files` in its requirements, and not
 * `outbound_network`.
 */
export interface LocalDriver {
  /** Opens the source. What does not exist or cannot be opened is a `configuration` error. */
  open(config: Connection, context: ConnectorContext): Promise<SourceLink>;
}

/** How to reach the source: over the network, or without it. */
export type SourceDriver = NetworkDriver | LocalDriver;

/** Says whether the driver is of a local source, without a network. */
export function isLocalDriver(driver: SourceDriver): driver is LocalDriver {
  return "open" in driver;
}
