/**
 * La costura entre el conector y tu fuente. TODO lo que sabe de la fuente real (su protocolo, su
 * librería, sus errores) va detrás de estas dos interfaces; el resto del conector (`connector.ts`)
 * solo cumple el contrato y no cambia cuando cambias de fuente.
 *
 * Qué haces tú: escribir un `SourceDriver` real en `driver.ts`. Qué hace la suite de conformidad
 * mientras tanto: usar el de mentira de `testing/fake-source.ts`.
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
 * Los datos de conexión, ya validados contra los campos del manifiesto. El tipo sale de los campos:
 * si cambias `config.fields`, el compilador te marca dónde falta seguirlo.
 */
export type Connection = ConfigOf<typeof PLANTILLA_MANIFEST>;

/** Las filas de un recurso, ya en la forma única de cada tipo (`createRowEncoder`). */
export interface Scan {
  readonly columns: readonly ColumnInfo[];
  /**
   * Una fila por vez. Si `call.signal` se activa, deja de entregar y lanza (cualquier error vale);
   * cuando se deja de leer antes de tiempo, suelta lo que tenía tomado en la fuente (`finally`).
   */
  readonly rows: AsyncIterable<Row>;
}

/** Una conexión abierta a la fuente. Cada método lanza `SourceError` con la clase que corresponde. */
export interface SourceLink {
  /**
   * Presenta la credencial. Una credencial equivocada es un error `authentication`. Falta si la
   * fuente no tiene credencial: la prueba de conexión no informa ese paso.
   */
  authenticate?(): Promise<void>;
  /** Comprueba que la credencial puede leer. Si no, error `permission`. */
  checkRead(): Promise<void>;
  /**
   * Averigua si la credencial además puede escribir. `not_detected` es una revisión completa:
   * dilo solo si miraste todo lo que tu fuente deja mirar. Si miraste una parte (una tabla, las
   * primeras cien) o no hay forma de saberlo, `unknown`.
   */
  detectWrite(): Promise<WriteAccess>;
  /** La versión que informa la fuente, para mostrarla en la prueba de conexión. */
  version(): string | undefined;
  /** Los recursos de la fuente, hasta `max`. `truncated` avisa si había más. */
  catalog(max: number): Promise<{ resources: CatalogResource[]; truncated: boolean }>;
  /** Abre la lectura de un recurso. Un recurso que no existe es un error `configuration`. */
  scan(path: readonly string[], call: CallOptions): Promise<Scan>;
  /** Cierra la conexión. Llamarlo dos veces no es un error. */
  close(): Promise<void>;
}

/** Cómo llegar a una fuente por la red. Los dos pasos son los dos primeros de la prueba de conexión. */
export interface NetworkDriver {
  /** Averigua a dónde conectarse: siempre por `context.network.endpoint`, nunca por tu cuenta. */
  resolve(config: Connection, context: ConnectorContext): Promise<NetworkEndpoint>;
  /** Abre la conexión, sin presentar la credencial todavía. */
  connect(
    endpoint: NetworkEndpoint,
    config: Connection,
    context: ConnectorContext,
  ): Promise<SourceLink>;
}

/**
 * Cómo llegar a una fuente local, que no sale a la red: un archivo del servidor, algo embebido.
 * No hay servidor que encontrar, así que la prueba de conexión no informa el paso `resolve`.
 * Un conector así declara `local_files` en sus requisitos, y no `outbound_network`.
 */
export interface LocalDriver {
  /** Abre la fuente. Lo que no existe o no se puede abrir es un error `configuration`. */
  open(config: Connection, context: ConnectorContext): Promise<SourceLink>;
}

/** Cómo llegar a la fuente: por la red, o sin ella. */
export type SourceDriver = NetworkDriver | LocalDriver;

/** Dice si el driver es de una fuente local, sin red. */
export function isLocalDriver(driver: SourceDriver): driver is LocalDriver {
  return "open" in driver;
}
