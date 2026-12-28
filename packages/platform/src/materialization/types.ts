/**
 * El almacén de materialización (ADR 0033): donde se copian las filas de las fuentes que no
 * ejecutan consultas (archivos, planillas, APIs) para consultarlas con SQL.
 *
 * Es un adaptador más de la instalación: este es su contrato, `postgres.ts` la implementación
 * de siempre (un esquema por conexión en la misma base) y `describeMaterializationStoreConformance`
 * la suite que toda implementación pasa. Un motor analítico embebido se suma como otra
 * implementación, sin tocar a quien usa el almacén.
 *
 * Las tablas son de la conexión que las cargó, no del espacio (ADR 0064): cada conexión tiene su
 * lugar, igual que una conexión de SQL tiene su base, y una conexión no ve el lugar de otra. Lo que
 * guarda un dataset (ADR 0269) no es de ninguna: vive en un lugar propio del espacio.
 *
 * Dos caminos, con credenciales distintas:
 * - Escribir (`replaceTable`, `dropTable`, `dropConnection`) lo hace la app con su propia
 *   credencial, con nombres que ella revisa y valores que viajan aparte del texto.
 * - Leer (`openSession`) lo hace una credencial aislada, una por conexión, que solo puede leer las
 *   tablas de esa conexión. Por ahí corre el SQL que escribe una persona, así que esa credencial
 *   es la garantía: ni con una consulta armada a propósito llega a otra cosa.
 */
import type {
  CallOptions,
  Capability,
  Catalog,
  CommonType,
  ExecuteRequest,
  IntrospectRequest,
  ResultCursor,
  Row,
  SqlDialect,
} from "@mixto/connectors";
import type { DatabaseExecutor } from "@mixto/db";

/** Una columna de una tabla que se carga: el nombre con que se escribe en la consulta y su tipo. */
export interface StoreColumn {
  readonly name: string;
  readonly type: CommonType;
}

/** Una columna como quedó en el almacén. */
export interface StoredColumn extends StoreColumn {
  /** El tipo que le dio el almacén, solo para mostrar: `bigint`, `timestamp with time zone`. */
  readonly sourceType: string;
}

/** Las filas de una carga, por lotes. Cada fila trae un valor por columna, en su forma común. */
export type StoreRows = AsyncIterable<readonly Row[]> | Iterable<readonly Row[]>;

/**
 * De quién es un lugar del almacén: una conexión, y el espacio al que pertenece. El lugar es de
 * la conexión; el espacio va para encontrar lo que quedó del formato anterior, en que las tablas
 * eran del espacio (ADR 0064).
 */
export interface StoreOwner {
  readonly workspaceId: string;
  readonly connectionId: string;
}

/**
 * El lugar de los datasets guardados de un espacio (ADR 0269). No es de ninguna conexión: ahí se
 * juntan las copias de todas, para poder cruzarlas, y ninguna sesión de una conexión lo ve.
 */
export interface SavedDatasetsOwner {
  readonly workspaceId: string;
  readonly savedDatasets: true;
}

/** De quién es un lugar del almacén: una conexión, o los datasets guardados de un espacio. */
export type StorePlaceOwner = StoreOwner | SavedDatasetsOwner;

/** Una copia que lee un dataset encadenado, y las columnas que puede ver de ella. */
export interface ReadingSource {
  /** El dataset de la copia. */
  readonly datasetId: string;
  /** La tabla de la copia en el lugar de los datasets guardados. */
  readonly table: string;
  readonly columns: readonly string[];
}

/**
 * Lo que lee un dataset que lee de otros (ADR 0275): esas columnas de esas copias, y nada más del
 * lugar de los datasets guardados. No es un lugar propio: es una credencial de lectura más
 * angosta sobre él, una por dataset y por conjunto de columnas. Solo sirve para abrir una sesión.
 */
export interface SavedReadingOwner {
  readonly workspaceId: string;
  /** El dataset que lee. */
  readonly readingOf: string;
  readonly sources: readonly ReadingSource[];
}

/** De quién es una sesión de lectura del almacén. */
export type SessionOwner = StorePlaceOwner | SavedReadingOwner;

/** Un dataset que tiene credenciales de lectura en el almacén. */
export interface ReadingRef {
  readonly workspaceId: string;
  readonly datasetId: string;
}

export type ReplaceTableRequest = StorePlaceOwner & TableLoad;

export interface TableLoad {
  /** El nombre con que se escribe en la consulta. Se crea si no existe y se reemplaza si existe. */
  readonly table: string;
  readonly columns: readonly StoreColumn[];
  readonly rows: StoreRows;
  /** Filas que puede tener, como máximo. Una más hace fallar la carga (`limit_exceeded`). */
  readonly maxRows?: number;
  /**
   * Lo más que puede ocupar en el almacén, en bytes, con sus índices. Se mide mientras se carga y
   * otra vez al terminar: pasarse hace fallar la carga (`validation_failed`, motivo
   * `table_too_large`) y la tabla queda como estaba. Con esto, el resultado dice cuánto ocupó.
   */
  readonly maxBytes?: number;
  /**
   * El nombre de una columna que el almacén agrega con la posición de cada fila, desde 1 y con un
   * índice, para poder devolverlas en el orden en que llegaron: una tabla no guarda ningún orden.
   * No puede ser el de otra columna, y no va en las columnas del resultado.
   */
  readonly positionColumn?: string;
  /**
   * El número de esta carga en la cuenta (`materialization.load_id`), si la carga es de la cuenta.
   * El almacén lo anota junto a la tabla y solo la pone si la fila todavía nombra esta carga: si
   * otra tomó el nombre mientras esta corría, falla (`conflict`) y la tabla queda como estaba.
   */
  readonly loadId?: string;
  /**
   * Lo que la cuenta hace con la carga (ADR 0069, "El paso de la cuenta al cargar"): dejar su fila
   * `ready` con las columnas, la cuenta de filas, la hora y el origen. El almacén lo corre en la
   * misma transacción en que cambia la tabla, al final y con el candado de la conexión, y la
   * transacción se confirma solo si el paso termina. Si falla, la tabla anterior sigue ahí, entera,
   * y su error sale tal cual. Así la tabla y la fila nunca dicen cosas distintas: o la carga
   * anterior entera, o la nueva entera.
   *
   * Si la carga se cancela, o falla antes de cambiar la tabla, el paso no corre.
   *
   * Una implementación que guarde las tablas fuera de la base de la cuenta no puede usar una
   * transacción para esto, y tiene que dar lo mismo de otra forma: que ninguna tabla se pueda
   * consultar sin que su fila diga que es la suya.
   */
  readonly account?: LoadAccountStep;
  /** Cancela la carga. La tabla queda como estaba. */
  readonly signal?: AbortSignal;
}

/**
 * Lo que la cuenta hace cuando una carga cambia la tabla. Recibe la transacción del cambio y lo
 * que quedó cargado.
 */
export type LoadAccountStep = (tx: DatabaseExecutor, loaded: ReplaceTableResult) => Promise<void>;

/**
 * Lo que la cuenta (`materialization`) hace con la baja de una tabla: quitar la fila que la
 * describe y anotarlo. Recibe la transacción de la baja.
 */
export type AccountStep = (tx: DatabaseExecutor) => Promise<void>;

export interface DropTableOptions {
  /**
   * Lo que la cuenta hace con la baja (ADR 0069). El almacén lo corre en la misma transacción en
   * que quita la tabla, después de quitarla y con el mismo candado con que una carga pone la suya
   * (la que primero mira que la fila todavía la nombre, `ReplaceTableRequest.loadId`). Si falla,
   * la tabla vuelve, nada cambió y su error sigue tal cual. Así la fila y la tabla se van juntas:
   * una carga que puso su tabla antes la ve quitada con su fila, y una que llega después ya no
   * encuentra la fila y no pone nada.
   *
   * Una implementación que guarde las tablas fuera de la base de la cuenta no puede usar una
   * transacción para esto, y tiene que dar lo mismo de otra forma: que ninguna carga ponga su
   * tabla entre la baja y el paso de la cuenta.
   */
  readonly account?: AccountStep;
}

export interface ReplaceTableResult {
  readonly rowCount: number;
  readonly columns: readonly StoredColumn[];
  /** Lo que ocupa la tabla en el almacén, si la carga puso un tope (`maxBytes`). */
  readonly bytes?: number;
}

/**
 * Una sesión de solo lectura sobre las tablas de una conexión. Tiene la forma de la sesión de un
 * conector de la familia SQL (`@mixto/connectors`), así el motor de consultas la usa igual que
 * cualquier otra. Atiende un llamado a la vez y quien la abre la cierra.
 */
export interface StoreSession {
  /** Las tablas de la conexión con sus columnas. El camino de cada una es solo su nombre. */
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  /** Corre una sentencia de lectura sobre las tablas de la conexión y entrega el resultado por lotes. */
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  /** Suelta la conexión. Llamarlo dos veces no es un error. */
  close(): Promise<void>;
}

export interface OpenSessionOptions {
  /** Deja de esperar la apertura. */
  readonly signal?: AbortSignal;
}

export interface MaterializationStore {
  /** Cómo se escriben las consultas sobre el almacén, como lo necesita el motor. */
  readonly dialect: SqlDialect;
  /** Lo que sabe hacer una sesión, como lo declararía el manifiesto de un conector. */
  readonly capabilities: readonly Capability[];

  /**
   * Carga una tabla entera y la pone en lugar de la anterior de una vez: quien consulta ve la
   * anterior o la nueva, nunca una a medias. Si la carga falla o se cancela, la anterior queda.
   */
  replaceTable(request: ReplaceTableRequest): Promise<ReplaceTableResult>;
  /**
   * Borra una tabla de la conexión. Borrar una que no existe no es un error. Con `account`, la
   * cuenta cambia en la misma transacción (ver `DropTableOptions`).
   *
   * En el lugar de los datasets guardados no espera a quien lee la tabla: quien lee una copia
   * para armar otra necesita, con la lectura abierta, el mismo candado con que aquí se quita. Si
   * la están leyendo, falla (`table_busy`), nada cambia y quien llama lo intenta después.
   */
  dropTable(owner: StorePlaceOwner, table: string, options?: DropTableOptions): Promise<void>;
  /**
   * Abre una sesión que solo lee las tablas de ese lugar. Con un `SavedReadingOwner`, solo las
   * columnas que nombra; si una de esas copias ya no está, falla (`saved_copy_gone`, con la
   * tabla en `table`).
   */
  openSession(owner: SessionOwner, options?: OpenSessionOptions): Promise<StoreSession>;
  /** Borra las credenciales de lectura de un dataset que lee de otros. Se puede repetir. */
  dropReading(reading: ReadingRef): Promise<void>;
  /** Los datasets que tienen credenciales de lectura, para quitar las de los que ya no están. */
  listReading(): Promise<ReadingRef[]>;
  /**
   * Quita las credenciales de lectura que ya no leen nada: las de columnas u orígenes que el
   * dataset dejó de nombrar, cuando se borraron las copias que leían. Devuelve cuántas quitó.
   */
  dropIdleReadings(): Promise<number>;
  /**
   * Borra todo lo de la conexión en el almacén: sus tablas y su credencial de lectura. Desde que
   * termina, nada vuelve a abrir ni a crear el lugar de esa conexión: una sesión que se pide
   * después se rechaza (`not_found`), también si se pidió antes y llega tarde. Se puede repetir.
   */
  dropConnection(owner: StoreOwner): Promise<void>;
  /**
   * El formato anterior, si el almacén tuvo uno (ADR 0064): lo tiene el de Postgres, que guardaba
   * las tablas por espacio. Uno que nació con el formato de hoy no lo tiene.
   */
  readonly legacy?: LegacyStoreFormat;
  /** Suelta las conexiones que tenga abiertas. */
  close(): Promise<void>;
}

/** Lo que hizo la conversión del formato anterior de un espacio (ADR 0064). */
export interface LegacyConversion {
  /** Las tablas que pasaron del lugar del espacio al de la conexión que las cargó. */
  readonly moved: number;
  /**
   * De esas, las que reemplazaron a una que la conexión ya tenía con ese nombre: la del espacio la
   * dejó después una instancia con el formato anterior, con una carga entera, y es la que vale.
   */
  readonly replaced: number;
  /**
   * Las que siguen en el lugar del espacio con otra del mismo nombre en su conexión, sin que se
   * pueda saber cuál vale. No se tocó ninguna: la conexión lee la suya hasta que esa tabla se
   * vuelva a cargar o se quite.
   */
  readonly unsettled: number;
}

/** Lo que dejó la retirada del lugar anterior de un espacio. */
export type LegacyRetirement =
  /**
   * El lugar anterior ya no tiene nada con dueña: su credencial no existe y, si quedó vacío, su
   * esquema tampoco. Lo que no tiene dueña (`orphans`) se queda, sin credencial que lo lea, y la
   * retirada queda anotada con eso. `removed` dice si fue esta llamada la que lo retiró: entre dos
   * a la vez, solo una.
   */
  | { readonly retired: true; readonly orphans: number; readonly removed: boolean }
  /**
   * Todavía queda alguna tabla con dueña en el lugar del espacio, o una de la que no se sabe cuál
   * de las dos copias vale (`unsettled`): no se tocó nada.
   */
  | { readonly retired: false; readonly pending: number };

/**
 * El motivo del error (`conflict`) de `convert` y `retire` cuando el código anterior volvió a
 * aparecer en un espacio ya retirado: su rol existe de nuevo, o hay en su esquema algo que no
 * estaba al retirarlo. Solo lo hace una instancia con el código anterior, que actualizar a esta
 * versión exige detener (ADR 0064). No se toca ninguna copia: lo decide quien opera.
 */
export const LEGACY_REAPPEARED = "legacy_reappeared";

/** Lo que se vio del código anterior en un espacio ya retirado. Va en `details` del error. */
export interface LegacyReappearance {
  /** El rol del espacio existe de nuevo. */
  readonly role: boolean;
  /** Cuántos objetos hay en el esquema del espacio que no estaban al retirarlo. */
  readonly tables: number;
}

/**
 * Cómo se deja atrás el formato anterior, en el que las tablas eran del espacio (ADR 0064). Cada
 * operación sobre una conexión ya pasa antes sus tablas a su lugar; esto es para la cola, que
 * termina lo que nadie tocó y retira lo que queda del espacio. Todo se puede repetir y cortar.
 */
export interface LegacyStoreFormat {
  /**
   * Los espacios cuyo lugar anterior todavía no se retiró, y los ya retirados donde volvió a
   * aparecer el código anterior.
   */
  workspaces(): Promise<string[]>;
  /**
   * Pasa cada tabla del lugar del espacio a la conexión que la cargó, según la cuenta. En un
   * espacio ya retirado no pasa nada, y si el código anterior volvió a aparecer, falla con
   * `LEGACY_REAPPEARED` sin tocar nada.
   */
  convert(workspaceId: string): Promise<LegacyConversion>;
  /**
   * Si en el lugar del espacio ya no queda ninguna tabla con dueña, quita su credencial y, si
   * quedó vacío, su esquema, y anota la retirada. Si queda alguna, no toca nada. En un espacio ya
   * retirado donde volvió a aparecer el código anterior, falla con `LEGACY_REAPPEARED`.
   */
  retire(workspaceId: string): Promise<LegacyRetirement>;
}
