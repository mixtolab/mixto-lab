/**
 * El almacén de materialización en Postgres (ADR 0033 y 0064): en la misma base de la app, un
 * esquema por conexión, y un rol de lectura por conexión que solo puede leer ese esquema. Las
 * tablas son de la conexión que las cargó: una conexión de archivos se comporta como una de SQL,
 * que tiene su base, y la base misma impide que una lea las tablas de otra.
 *
 * Lo que vive en la base, con nombres que salen de la conexión y que nadie escribe a mano:
 * - `mixto_data_c_<conexión>`: las tablas de la conexión. Su dueño es la credencial de la app.
 * - `mixto_data_d_<espacio>`: lo que guardan los datasets del espacio (ADR 0269), con su propio rol
 *   de lectura. Ninguna conexión lo ve, y no viene del formato anterior: nada se convierte hacia ahí.
 * - `mixto_data_load`: donde se arma una carga antes de ponerla en su lugar. El rol de lectura
 *   no la ve: nadie lee una tabla a medias.
 * - `mixto_reader_<huella>`: el rol de lectura de la conexión. Entra con su propia clave, que la
 *   app deriva de su secreto y nunca guarda, y solo puede leer las tablas de su esquema. Su nombre
 *   lleva una huella de la conexión y de la base, porque los roles son de todo el servidor: dos
 *   bases en el mismo servidor (una copia restaurada al lado, la de pruebas) no se pisan.
 *
 * Por qué un rol con su propia entrada y no `SET ROLE` sobre la conexión de la app: lo que una
 * consulta hace con `SET ROLE` lo puede deshacer otra consulta en la misma conexión (con
 * `set_config('role', ...)` dentro de la misma sentencia, por ejemplo). Una conexión que entró
 * con el rol de lectura no tiene a qué volver.
 *
 * Además, en `mixto_data_load` viven dos tablas de la app que el rol de lectura no alcanza:
 * - `mixto_lock`, con que las instancias se ordenan entre sí (una toma una fila y las demás
 *   esperan), así ninguna consulta puede trabar a la app tomándola;
 * - `mixto_gone`, las conexiones cuyo lugar se borró: nada lo vuelve a crear (ADR 0064);
 * - `mixto_retired`, los espacios cuyo lugar del formato anterior se retiró (abajo).
 *
 * La app crea y mantiene todo esto sola (`prepare`): necesita el permiso de crear roles. Sin él,
 * el almacén avisa que no está disponible y no abre nada. Cada vez que prepara una conexión,
 * comprueba en la base que el rol está aislado (`isolationProblems`); si no lo está, no abre
 * ninguna sesión.
 *
 * **El formato anterior** (hasta el ADR 0064): las tablas eran del espacio, en
 * `mixto_data_<espacio>`, con un rol por espacio. Antes de cualquier operación sobre una conexión,
 * el almacén pasa a su esquema las tablas que la cuenta (`materialization`) dice que son suyas y
 * que siguen en el esquema del espacio (`convertConnection`). La cola termina lo que nadie tocó y
 * retira el rol y el esquema del espacio cuando ya no queda nada con dueña (`legacy.retire`).
 *
 * **Retirado, no se vuelve a convertir** (decisión del equipo, 20-nov-2026): actualizar a esta
 * versión exige detener antes toda instancia con el código anterior. La retirada queda anotada, y
 * cada tabla que quedó en el esquema del espacio (sin dueña) lleva una nota en su comentario.
 * Desde ahí nada pasa de ese esquema a una conexión. Si el rol del espacio vuelve a aparecer, o
 * aparece allá una tabla sin la nota (las dos cosas solo las hace el código anterior), la cola da
 * error y lo deja en el registro, sin tocar ninguna de las dos copias (`legacy_reappeared`). Quien
 * opera detiene esa instancia, decide y borra la marca; la cola vuelve a las reglas de antes.
 *
 * Una tabla del esquema del espacio es de una conexión solo si su fila de la cuenta **terminó una
 * carga** (`refreshed_at`): que una fila lleve su nombre no alcanza. Una fila que nunca cargó (una
 * carga que falló, o que va por la mitad) no se lleva una tabla que quedó allá sin fila, que puede
 * haber sido de otra conexión. Y lo que este código escribe en el lugar de una conexión nunca deja
 * atrás una copia con el mismo nombre en el esquema del espacio: cargar la tabla o quitarla se
 * lleva también esa copia.
 *
 * **Quitar una tabla se lleva su fila** (ADR 0069): `dropTable` corre, en la misma transacción y
 * con el candado de la conexión, el paso de la cuenta que le pasa quien llama. Por eso toda
 * transacción del almacén va en `read committed`, diga lo que diga la base (`begin`).
 *
 * **Cargar una tabla anota su fila** (ADR 0069, "El paso de la cuenta al cargar"): `replaceTable`
 * corre, al final de la transacción que cambia la tabla y con los mismos candados, el paso de la
 * cuenta que le pasa quien llama (la fila `ready` con sus columnas, su cuenta, su hora y su
 * origen). Se confirman las dos cosas o ninguna: si el proceso muere en cualquier punto, queda la
 * carga anterior entera o la nueva entera, nunca la tabla de una con la fila de otra.
 *
 * **El número de carga va con la tabla** (como su comentario en la base): cada tabla del lugar de
 * una conexión dice qué carga de la cuenta la escribió, y una carga solo pone su tabla si la fila
 * todavía la nombra. Con eso, si la conversión encuentra dos copias con el mismo nombre (una
 * instancia con el código anterior cargó después en el esquema del espacio), sabe cuál describe la
 * fila sin suponer cuál llegó última: si la fila está lista con el número de la tabla de la
 * conexión, la del espacio es ajena y no se toca; si está lista con otro, esa carga la terminó el
 * código anterior, su tabla es la del espacio y reemplaza a la de antes.
 */
import { createHash, createHmac } from "node:crypto";
import type { Capability, CommonValue, SqlDialect } from "@mixto/connectors";
import { POSTGRES_FORMULAS, SourceError } from "@mixto/connectors";
import {
  AppError,
  createLogger,
  isAppError,
  isUuid,
  type Logger,
  uuidv7,
  uuidv7Time,
} from "@mixto/core";
import { schema as accountSchema, createUnlessPresent, withQueryDeadline } from "@mixto/db";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import { parseIntoClientConfig } from "pg-connection-string";
import { isolationProblems, type Queryable } from "./isolation";
import { checkColumns, checkTableName } from "./names";
import { sqlStateOf, toStoreError } from "./postgres-errors";
import { createStoreSession, quoteIdent as q } from "./postgres-session";
import {
  doesNotFit,
  INSTANT,
  isInstant,
  LOCAL_DATETIME,
  rejectedValue,
  STORAGE,
  type StorageType,
  storageText,
} from "./postgres-values";
import { type AcquiredReaderClient, createReaderPool } from "./reader-pool";
import { scramVerifier } from "./scram";
import {
  type DropTableOptions,
  LEGACY_REAPPEARED,
  type LegacyConversion,
  type LegacyReappearance,
  type LegacyRetirement,
  type LegacyStoreFormat,
  type MaterializationStore,
  type OpenSessionOptions,
  type ReadingRef,
  type ReplaceTableRequest,
  type ReplaceTableResult,
  type SavedDatasetsOwner,
  type SavedReadingOwner,
  type SessionOwner,
  type StoreColumn,
  type StoredColumn,
  type StoreOwner,
  type StorePlaceOwner,
  type StoreRows,
  type StoreSession,
} from "./types";

/** El prefijo de los esquemas del almacén. Ningún otro objeto de la base empieza así. */
export const STORE_SCHEMA_PREFIX = "mixto_data_";
/** Donde se arman las cargas. */
export const LOAD_SCHEMA = `${STORE_SCHEMA_PREFIX}load`;
/**
 * El prefijo de los esquemas de las conexiones. Lleva `c_` para no calzar nunca con uno del
 * formato anterior (`mixto_data_` y 32 dígitos hexadecimales) ni con el de las cargas.
 */
export const CONNECTION_SCHEMA_PREFIX = `${STORE_SCHEMA_PREFIX}c_`;
/** El prefijo de los esquemas de los datasets guardados: uno por espacio (ADR 0269). */
export const SAVED_SCHEMA_PREFIX = `${STORE_SCHEMA_PREFIX}d_`;
/** Los esquemas del formato anterior: uno por espacio, con su identificador sin guiones. */
export const LEGACY_SCHEMA_PATTERN = /^mixto_data_[0-9a-f]{32}$/;
/** El prefijo de los roles de lectura. */
export const READER_ROLE_PREFIX = "mixto_reader_";
/**
 * La tabla con que las instancias de la app se ordenan entre sí: una fila por cosa que se toma.
 * Vive donde se arman las cargas, que el rol de lectura no alcanza.
 */
export const LOCK_TABLE = "mixto_lock";
/** Las conexiones cuyo lugar se borró. Vive junto a la de los candados. */
export const GONE_TABLE = "mixto_gone";
/** Los espacios cuyo lugar del formato anterior se retiró. Vive junto a la de los candados. */
export const RETIRED_TABLE = "mixto_retired";
/**
 * La nota que la retirada deja en el comentario de cada tabla que queda en el esquema del espacio
 * (sin dueña). El código anterior no comenta tablas: una sin la nota la puso alguien después. Va
 * en el comentario y no por el número de cada objeto (`oid`) porque una base restaurada de un
 * respaldo conserva los comentarios y no los números.
 */
export const RETIRED_NOTE = "mixto/materialization-retired/v1";
/** Lo que se toma para preparar o borrar el lugar de una conexión: los roles son de todo el servidor. */
const STORE_LOCK = "store";
/**
 * El candado de una conexión. Lleva un prefijo: el del espacio es su identificador a secas, como
 * lo toma el código anterior al cambiar o quitar una tabla del espacio, y la conversión lo toma
 * también para no cruzarse con una instancia que todavía corra ese código.
 */
const connectionLock = (connectionId: string) => `connection/${connectionId}`;

/** El candado del lugar de los datasets guardados de un espacio. */
const savedLock = (workspaceId: string) => `saved/${workspaceId}`;

const LOAD_TABLE = /^l_[0-9a-f]{32}$/;
/** Una carga que quedó a medias (el proceso se cayó) se borra pasado este tiempo. */
const STALE_LOAD_MS = 24 * 60 * 60 * 1000;
/** Cada cuánto se buscan cargas abandonadas, como mucho. */
const SWEEP_EVERY_MS = 60 * 60 * 1000;
/** Cada cuánto se vuelve a preparar y comprobar el lugar de una conexión. */
const RECHECK_EVERY_MS = 60 * 60 * 1000;
/** Cuántas filas y cuántos bytes (aproximados) van en cada inserción. */
const CHUNK_ROWS = 5000;
const CHUNK_BYTES = 8 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
/**
 * Cuánto espera la app por un candado o por una tabla: el cambio de tabla, a que terminen las
 * consultas que leen la anterior; preparar, a otra instancia que prepara.
 */
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
/** Cuánto espera, a lo más, la conversión que va antes de una lectura del catálogo. */
const CATALOG_CONVERT_TIMEOUT_MS = 30_000;
/** El plazo más largo que acepta un temporizador, en milisegundos (casi 25 días). */
const MAX_TIMER_MS = 2_147_483_647;

const ROLE_COMMENT =
  "Mixto Lab: lectura aislada del almacen de materializacion de una conexion. La crea y la mantiene la app; no se toca a mano.";

/** Los nombres que no puede tener una columna: las columnas de sistema de cada tabla. */
const SYSTEM_COLUMNS = new Set(["tableoid", "xmin", "cmin", "xmax", "cmax", "ctid"]);
/**
 * Una tabla no puede empezar con `pg_`: el catálogo del sistema se busca antes que el esquema de
 * la conexión, y una tabla `pg_class` de la conexión nunca se leería.
 */
const isReservedTable = (name: string) => name.startsWith("pg_");
const isReservedColumn = (name: string) => SYSTEM_COLUMNS.has(name);

/** Lo que hizo la conversión de una conexión. */
type ConnectionConversion = Pick<LegacyConversion, "moved" | "replaced">;

/** Dónde vive una conexión en el almacén. */
export interface StorePlace {
  readonly schema: string;
  readonly role: string;
}

export interface PostgresMaterializationStore extends MaterializationStore {
  /** El esquema y el rol de un lugar. Para quien opera la instalación y para las pruebas. */
  placeOf(owner: StorePlaceOwner): Promise<StorePlace>;
  /** El esquema y el rol de un espacio en el formato anterior. */
  legacyPlaceOf(workspaceId: string): Promise<StorePlace>;
  /**
   * El formato anterior: un esquema y un rol por espacio. `convert` pasa cada tabla, conexión por
   * conexión, lo mismo que hace sola cada operación sobre una conexión. `retire` le quita al rol
   * anterior todo permiso y lo borra, y borra el esquema si quedó vacío; una tabla sin dueña (sin
   * fila en la cuenta) no se borra: queda donde está, sin rol que la lea y con la nota de la
   * retirada. La retirada queda anotada: desde ahí, si el código anterior vuelve a aparecer,
   * `convert` y `retire` fallan (`legacy_reappeared`) sin tocar nada.
   */
  readonly legacy: LegacyStoreFormat;
}

export interface PostgresMaterializationStoreOptions {
  /** El pool de la app: con su credencial se carga y se mantiene el almacén. */
  readonly pool: Pool;
  /** La dirección de la base. Los roles de lectura entran por la misma, con su nombre y su clave. */
  readonly databaseUrl: string;
  /** El secreto del que se derivan las claves de los roles de lectura. Al menos 32 bytes. */
  readonly roleSecret: Uint8Array;
  /** Conexiones abiertas como máximo entre todos los roles de lectura del almacén. */
  readonly readerPoolMax?: number;
  /**
   * Conexiones de ese tope que puede tener un solo espacio (ADR 0114). Sin valor, ninguno queda
   * limitado: quien arma el almacén de la app le pone la mitad (`MATERIALIZATION_POOL_MAX_PER_SPACE`).
   */
  readonly readerPoolMaxPerSpace?: number;
  /** Cuánto espera la app por un candado o por una tabla, en milisegundos. */
  readonly lockTimeoutMs?: number;
  readonly logger?: Logger;
  /** El reloj. Para las pruebas. */
  readonly now?: () => number;
}

/** La llave de las claves de los roles, derivada del secreto de la instalación. */
export function materializationRoleSecret(authSecret: string): Uint8Array {
  return new Uint8Array(
    createHash("sha256").update(`mixto/materialization-role/v1:${authSecret}`).digest(),
  );
}

function unavailable(problem: string): AppError {
  return new AppError("config_invalid", "The materialization store is not available", {
    details: { reason: "store_unavailable", problem },
  });
}

function notIsolated(): AppError {
  return new AppError("config_invalid", "The materialization store is not isolated", {
    details: { reason: "store_not_isolated" },
  });
}

/** La conexión ya no tiene lugar en el almacén: se borró (`dropConnection`). */
function connectionGone(): AppError {
  return new AppError("not_found", "The connection is not in the materialization store", {
    details: { reason: "connection_removed" },
  });
}

/**
 * El código anterior volvió a aparecer en un espacio ya retirado: su rol existe de nuevo, o hay
 * en su esquema una tabla que no estaba al retirarlo. No se tocó nada (ADR 0064).
 */
function reappeared(workspaceId: string, seen: LegacyReappearance): AppError {
  return new AppError("conflict", "The previous store format reappeared in a retired workspace", {
    details: { reason: LEGACY_REAPPEARED, workspaceId, role: seen.role, tables: seen.tables },
  });
}

function checkId(
  id: string,
  reason: "invalid_workspace" | "invalid_connection" | "invalid_load" | "invalid_dataset",
): string {
  if (!isUuid(id)) {
    throw new AppError("validation_failed", "The store owner is not valid", {
      details: { reason },
    });
  }
  return id.toLowerCase();
}

/** Otra carga tomó el nombre mientras esta corría: la tabla de esta no se pone. */
function superseded(): AppError {
  return new AppError("conflict", "The load is no longer the current one of its table", {
    details: { reason: "loading" },
  });
}

function checkWorkspaceId(workspaceId: string): string {
  return checkId(workspaceId, "invalid_workspace");
}

/** Revisa de quién es el lugar y lo deja en minúsculas, la forma con que se nombra todo. */
function checkOwner(owner: StoreOwner): StoreOwner {
  if (owner === null || typeof owner !== "object") {
    throw new AppError("validation_failed", "The store owner is not valid", {
      details: { reason: "invalid_connection" },
    });
  }
  return {
    workspaceId: checkWorkspaceId(owner.workspaceId),
    connectionId: checkId(owner.connectionId, "invalid_connection"),
  };
}

/** Si el lugar es el de los datasets guardados de un espacio, y no el de una conexión. */
const isSaved = (owner: StorePlaceOwner): owner is SavedDatasetsOwner => "savedDatasets" in owner;

/** Lo mismo que `checkOwner`, para cualquiera de los dos lugares. */
function checkPlaceOwner(owner: StorePlaceOwner): StorePlaceOwner {
  if (owner === null || typeof owner !== "object" || !isSaved(owner)) return checkOwner(owner);
  // Un lugar es de una conexión o de los datasets del espacio, nunca de los dos.
  if (owner.savedDatasets !== true || "connectionId" in owner) {
    throw new AppError("validation_failed", "The store owner is not valid", {
      details: { reason: "invalid_place" },
    });
  }
  return { workspaceId: checkWorkspaceId(owner.workspaceId), savedDatasets: true };
}

const isReading = (owner: SessionOwner): owner is SavedReadingOwner =>
  owner !== null && typeof owner === "object" && "readingOf" in owner;

const invalidPlace = (): AppError =>
  new AppError("validation_failed", "The store owner is not valid", {
    details: { reason: "invalid_place" },
  });

/** Revisa lo que lee un dataset encadenado y lo ordena: la credencial se nombra por esto. */
function checkReadingOwner(owner: SavedReadingOwner): SavedReadingOwner {
  if ("connectionId" in owner || "savedDatasets" in owner) throw invalidPlace();
  if (!Array.isArray(owner.sources) || owner.sources.length === 0) throw invalidPlace();
  const sources = owner.sources.map((source) => {
    checkTableName(source.table, isReservedTable);
    checkColumns(
      source.columns.map((name: string) => ({ name, type: "text" as const })),
      isReservedColumn,
    );
    return {
      datasetId: checkId(source.datasetId, "invalid_dataset"),
      table: source.table,
      columns: [...source.columns].sort(),
    };
  });
  if (new Set(sources.map((source) => source.datasetId)).size !== sources.length) {
    throw invalidPlace();
  }
  return {
    workspaceId: checkWorkspaceId(owner.workspaceId),
    readingOf: checkId(owner.readingOf, "invalid_dataset"),
    sources: sources.sort((a, b) => (a.datasetId < b.datasetId ? -1 : 1)),
  };
}

/** El comienzo de la nota de las credenciales de lectura de un dataset encadenado. */
const READING_NOTE = "Mixto Lab: lectura de un dataset encadenado ";
const READING_NOTE_END = ". La crea y la mantiene la app; no se toca a mano.";

/** Una copia que iba a leer un dataset encadenado ya no está: hay una más nueva. */
const copyGone = (table: string): AppError =>
  new AppError("conflict", "A copy this dataset reads is no longer there", {
    details: { reason: "saved_copy_gone", table },
  });

/** El candado de un lugar. También sirve de llave para recordar que ya se preparó. */
const placeLock = (owner: StorePlaceOwner): string =>
  isSaved(owner) ? savedLock(owner.workspaceId) : connectionLock(owner.connectionId);

/** La carga ocupa más de lo que se le dejó. */
function tooLarge(maxBytes: number): AppError {
  return new AppError("validation_failed", "The table takes more space than allowed", {
    details: { reason: "table_too_large", maxBytes },
  });
}

/** Las filas de una carga, como lotes que se piden de a uno. */
function batchesOf(rows: StoreRows): AsyncIterator<readonly (readonly CommonValue[])[]> {
  if (Symbol.asyncIterator in rows) return rows[Symbol.asyncIterator]();
  const sync = rows[Symbol.iterator]();
  return {
    next: async () => sync.next(),
    return: async () => sync.return?.() ?? { done: true, value: undefined },
  };
}

/** Espera algo sin dejar de escuchar la cancelación. */
async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  onLate: (value: T) => void,
): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    // El trabajo ya partió: lo que traiga se suelta, y su falla no queda sin dueño.
    work.then(onLate, () => {});
    throw signal.reason;
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      // Lo que llegue después de la cancelación se suelta.
      work.then(onLate, () => {});
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

const isAuthFailure = (error: unknown) => {
  const state = sqlStateOf(error);
  return state === "28P01" || state === "28000";
};

/** Cierto si el esquema tiene una tabla con ese nombre. */
async function hasTable(db: Queryable, schema: string, table: string): Promise<boolean> {
  const found = await db.query(
    `select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`,
    [schema, table],
  );
  return (found.rowCount ?? 0) > 0;
}

async function hasSchema(db: Queryable, schema: string): Promise<boolean> {
  const found = await db.query("select 1 from pg_namespace where nspname = $1", [schema]);
  return (found.rowCount ?? 0) > 0;
}

async function hasRole(db: Queryable, role: string): Promise<boolean> {
  const found = await db.query("select 1 from pg_roles where rolname = $1", [role]);
  return (found.rowCount ?? 0) > 0;
}

/**
 * Cuándo una fila de la cuenta es dueña de la tabla del esquema anterior que lleva su nombre:
 * cuando terminó alguna carga. El formato anterior ponía la tabla y después anotaba la hora, así
 * que toda tabla que dejó tiene su fila con `refreshed_at`. Una fila sin esa hora nunca cargó
 * nada: la tabla de ese nombre no es suya (quedó de antes, sin fila), y no se le entrega.
 */
const LOADED = "m.refreshed_at is not null";

/**
 * Cuándo esa tabla del esquema anterior tiene que pasar: su fila terminó una carga y, si la
 * conexión ya tiene una con ese nombre, la fila no describe esa sino la del espacio. La fila
 * describe la de la conexión cuando no está lista (una carga sin terminar no describe nada nuevo)
 * o cuando su número de carga es el que la tabla de la conexión lleva anotado.
 */
const PENDING = `${LOADED} and not exists (
  select 1 from pg_class k join pg_namespace kn on kn.oid = k.relnamespace
  where kn.nspname = '${CONNECTION_SCHEMA_PREFIX}' || replace(m.connection_id::text, '-', '')
    and k.relname = m.table_name and k.relkind in ('r', 'p')
    and (m.status <> 'ready' or m.load_id is null
         or obj_description(k.oid, 'pg_class') is null
         or obj_description(k.oid, 'pg_class') = m.load_id::text))`;

/**
 * Cuándo no se puede saber cuál de las dos copias vale: la conexión tiene una con ese nombre y la
 * fila no está lista (tomar el nombre para una carga pisa el número de la anterior), o la tabla
 * de la conexión no lleva número anotado. Ahí no se mueve ni se reemplaza nada: la conexión sigue
 * leyendo la suya, la del espacio queda entera, y se avisa (`materialization.legacy_unsettled`).
 */
const UNSETTLED = `${LOADED} and exists (
  select 1 from pg_class k join pg_namespace kn on kn.oid = k.relnamespace
  where kn.nspname = '${CONNECTION_SCHEMA_PREFIX}' || replace(m.connection_id::text, '-', '')
    and k.relname = m.table_name and k.relkind in ('r', 'p')
    and (m.status <> 'ready' or m.load_id is null
         or obj_description(k.oid, 'pg_class') is null))`;

/**
 * Lo que se anota en una tabla que pasó del formato anterior sin que su fila dijera qué carga la
 * escribió (la fila no estaba lista). No es el número de ninguna carga: si después la fila queda
 * lista con uno, esa carga la terminó el código anterior.
 */
const UNKNOWN_LOAD = "sin-numero";

/**
 * Las tablas del esquema anterior de un espacio que la cuenta dice que son de esta conexión. La
 * cuenta (`materialization`, ADR 0033) vive en la misma base: es la que dice de quién es cada
 * tabla, y la conversión no tiene otra forma de saberlo.
 */
const LEGACY_OWNED_SQL = `
select c.relname::text as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1 and c.relkind in ('r', 'p')
  and exists (select 1 from materialization m
              where m.workspace_id = $2 and m.connection_id = $3 and m.table_name = c.relname::text
                and ${PENDING})
order by 1`;

/**
 * Cuántas tablas del esquema anterior de un espacio tienen que pasar a su dueña, de cuántas no se
 * puede saber, y cuántas cosas hay en total.
 */
const LEGACY_LEFT_SQL = `
select count(*) filter (where c.relkind in ('r', 'p') and exists (
         select 1 from materialization m
         where m.workspace_id = $2 and m.table_name = c.relname::text and ${PENDING}))::int as owned,
       count(*) filter (where c.relkind in ('r', 'p') and exists (
         select 1 from materialization m
         where m.workspace_id = $2 and m.table_name = c.relname::text and ${UNSETTLED}))::int as unsettled,
       count(*)::int as total
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1`;

/** Las conexiones con alguna tabla en el esquema anterior de un espacio. */
const LEGACY_OWNERS_SQL = `
select distinct m.connection_id::text as id
from pg_class c join pg_namespace n on n.oid = c.relnamespace
join materialization m on m.workspace_id = $2 and m.table_name = c.relname::text and ${PENDING}
where n.nspname = $1 and c.relkind in ('r', 'p')
order by 1`;

export function createPostgresMaterializationStore(
  options: PostgresMaterializationStoreOptions,
): PostgresMaterializationStore {
  const { pool, databaseUrl, roleSecret } = options;
  if (roleSecret.length < 32) throw new Error("The role secret must have at least 32 bytes");
  const logger = options.logger ?? createLogger();
  const now = options.now ?? Date.now;
  const readerPoolMax = Math.max(1, Math.floor(options.readerPoolMax ?? 10));
  const readerPoolMaxPerSpace = Math.min(
    readerPoolMax,
    Math.max(1, Math.floor(options.readerPoolMaxPerSpace ?? readerPoolMax)),
  );
  const lockTimeoutMs = Math.max(1, Math.floor(options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS));
  const readerBase = parseIntoClientConfig(databaseUrl);

  let databaseName: Promise<string> | undefined;
  /** Cada lugar preparado y comprobado, por el nombre de su candado. */
  const prepared = new Map<string, { at: number; place: Promise<StorePlace> }>();
  /** La conversión de cada conexión, por identificador de conexión. */
  const converted = new Map<string, { at: number; done: Promise<ConnectionConversion> }>();
  let lastSweep = 0;
  let closed = false;

  const secretFor = (label: string, role: string) =>
    createHmac("sha256", roleSecret).update(`${label}\u0000${role}`).digest();
  const passwordOf = (role: string) => secretFor("password", role).toString("base64url");
  const verifierOf = (role: string) =>
    scramVerifier(passwordOf(role), secretFor("salt", role).subarray(0, 16));

  const readerPool = createReaderPool({
    baseConfig: readerBase,
    passwordOf,
    maxConnections: readerPoolMax,
    maxPerSpace: readerPoolMaxPerSpace,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    applicationName: "mixto-materialization-reader",
    logger,
  });

  const currentDatabase = (): Promise<string> => {
    databaseName ??= pool
      .query<{ name: string }>("select current_database() as name")
      .then((result) => result.rows[0]?.name ?? "")
      .catch((error: unknown) => {
        databaseName = undefined;
        throw error;
      });
    return databaseName;
  };

  const roleOf = (label: string, database: string, id: string) =>
    `${READER_ROLE_PREFIX}${createHash("sha256")
      .update(`${label}\u0000${database}\u0000${id}`)
      .digest("hex")
      .slice(0, 24)}`;

  const placeOf = async (owner: StorePlaceOwner): Promise<StorePlace> => {
    const checked = checkPlaceOwner(owner);
    const database = await currentDatabase();
    if (isSaved(checked)) {
      const { workspaceId } = checked;
      return {
        schema: `${SAVED_SCHEMA_PREFIX}${workspaceId.replaceAll("-", "")}`,
        role: roleOf("mixto/materialization-role/saved/v1", database, workspaceId),
      };
    }
    const { connectionId } = checked;
    return {
      schema: `${CONNECTION_SCHEMA_PREFIX}${connectionId.replaceAll("-", "")}`,
      // Otra etiqueta que la del espacio: el rol de una conexión nunca se llama como el de un
      // espacio del formato anterior, que la conversión borra por su nombre.
      role: roleOf("mixto/materialization-role/connection/v1", database, connectionId),
    };
  };

  const savedSchemaOf = (workspaceId: string) =>
    `${SAVED_SCHEMA_PREFIX}${workspaceId.replaceAll("-", "")}`;

  /**
   * El rol de un dataset encadenado sale de lo que lee: si cambian las columnas que se le dejan
   * ver (una pasa a oculta), es otro rol, y el anterior no se vuelve a usar.
   */
  const readingPlaceOf = async (owner: SavedReadingOwner): Promise<StorePlace> => {
    const database = await currentDatabase();
    const { workspaceId, readingOf, sources } = owner;
    const what = JSON.stringify([
      workspaceId,
      readingOf,
      sources.map((source) => [source.datasetId, source.columns]),
    ]);
    return {
      schema: savedSchemaOf(workspaceId),
      role: roleOf("mixto/materialization-role/reading/v1", database, what),
    };
  };

  const legacyPlaceOf = async (workspaceId: string): Promise<StorePlace> => {
    const id = checkWorkspaceId(workspaceId);
    const database = await currentDatabase();
    return {
      schema: `${STORE_SCHEMA_PREFIX}${id.replaceAll("-", "")}`,
      role: roleOf("mixto/materialization-role/v1", database, id),
    };
  };

  /**
   * Cómo se ordenan las instancias de la app: cada una toma una fila de una tabla propia
   * (`select … for update`) y la suelta al terminar su transacción. No se usan los candados
   * sueltos de la base (`pg_advisory_lock`): esos los puede tomar cualquiera, también la consulta
   * de una persona, que además ve en `pg_locks` cuáles tiene tomados la app. Una fila de una
   * tabla que el rol de lectura no alcanza, no. Igual se espera a lo más un plazo.
   *
   * Se toman siempre en el mismo orden (todo el almacén, el espacio, la conexión), así dos
   * instancias no se esperan una a la otra.
   */
  const locks = `${q(LOAD_SCHEMA)}.${q(LOCK_TABLE)}`;
  const gone = `${q(LOAD_SCHEMA)}.${q(GONE_TABLE)}`;
  const retired = `${q(LOAD_SCHEMA)}.${q(RETIRED_TABLE)}`;
  let storeTables: Promise<void> | undefined;
  /**
   * Las crea si faltan, fuera de todo candado: los candados viven en una de ellas. Si otra instancia
   * las crea a la vez, se decide por lo que quedó, igual que el diario de las migraciones (ADR 0180).
   */
  const createStoreTables = async (): Promise<void> => {
    await createUnlessPresent(pool, `create schema if not exists ${q(LOAD_SCHEMA)}`, {
      schema: q(LOAD_SCHEMA),
    });
    await createUnlessPresent(pool, `create table if not exists ${locks} (name text primary key)`, {
      relation: locks,
    });
    await createUnlessPresent(
      pool,
      `create table if not exists ${gone} (connection_id uuid primary key, removed_at timestamptz not null default now())`,
      { relation: gone },
    );
    await createUnlessPresent(
      pool,
      `create table if not exists ${retired} (workspace_id uuid primary key, retired_at timestamptz not null default now())`,
      { relation: retired },
    );
  };
  const ensureStoreTables = (): Promise<void> => {
    storeTables ??= createStoreTables().catch((error: unknown) => {
      storeTables = undefined;
      throw error;
    });
    return storeTables;
  };
  /** Toma una fila hasta que termine la transacción. Si no existe, la crea. */
  const lock = async (client: PoolClient, name: string): Promise<void> => {
    for (;;) {
      await client.query(`insert into ${locks} (name) values ($1) on conflict do nothing`, [name]);
      const held = await client.query(`select 1 from ${locks} where name = $1 for update`, [name]);
      // Si otra transacción borró la fila mientras se esperaba, se crea de nuevo.
      if (held.rowCount === 1) return;
    }
  };
  /**
   * Cierto si el lugar de la conexión se borró. Se pregunta con su candado tomado. El de los
   * datasets guardados vive lo que vive el espacio: no se borra.
   */
  const isPlaceGone = async (client: PoolClient, owner: StorePlaceOwner): Promise<boolean> =>
    !isSaved(owner) && (await isGone(client, owner.connectionId));
  const isGone = async (client: PoolClient, connectionId: string): Promise<boolean> => {
    const found = await client.query(`select 1 from ${gone} where connection_id = $1`, [
      connectionId,
    ]);
    return (found.rowCount ?? 0) > 0;
  };
  /**
   * Cierto si la tabla de las retiradas existe. Se pregunta antes de leerla para no crear nada en
   * una instalación que nunca usó el almacén: sin la tabla, nadie se retiró.
   */
  const hasRetiredTable = async (db: Queryable): Promise<boolean> => {
    const found = await db.query<{ present: boolean }>(
      "select to_regclass($1) is not null as present",
      [retired],
    );
    return found.rows[0]?.present === true;
  };
  /**
   * Cierto si el lugar anterior del espacio ya se retiró (`legacy.retire`). La marca solo la pone
   * la retirada y solo la quita quien opera, a mano.
   */
  const isRetired = async (db: Queryable, workspaceId: string): Promise<boolean> => {
    if (!(await hasRetiredTable(db))) return false;
    const found = await db.query(`select 1 from ${retired} where workspace_id = $1`, [workspaceId]);
    return (found.rowCount ?? 0) > 0;
  };
  /**
   * Lo que dejó el código anterior en un espacio ya retirado: si su rol existe de nuevo, y cuántas
   * tablas hay en su esquema sin la nota de la retirada. Cuentan solo las de la credencial de la
   * app, que es con la que escribía el código anterior: una tabla que otro puso a mano no se toma
   * por suya.
   */
  const traceOf = async (db: Queryable, place: StorePlace): Promise<LegacyReappearance> => {
    const role = await hasRole(db, place.role);
    const found = await db.query<{ tables: number }>(
      `select count(*)::int as tables from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relkind in ('r', 'p') and pg_get_userbyid(c.relowner) = current_user
         and obj_description(c.oid, 'pg_class') is distinct from $2`,
      [place.schema, RETIRED_NOTE],
    );
    return { role, tables: found.rows[0]?.tables ?? 0 };
  };
  /**
   * Cierto si el esquema anterior del espacio existe y no se retiró: lo único en que la conversión
   * busca tablas. Una instalación que nació con el formato de hoy no lo tiene, y eso cuesta una
   * consulta.
   */
  const legacyOpen = async (workspaceId: string, place: StorePlace): Promise<boolean> => {
    if (!(await hasSchema(pool, place.schema))) return false;
    return !(await isRetired(pool, workspaceId));
  };
  /**
   * Toma una copia guardada para quitarla, sin esperar a quien la lea (ADR 0275). Se llama con el
   * candado del lugar tomado, y quien lee una copia para armar otra pide ese candado con la
   * lectura abierta: esperarlo aquí dejaba a los dos trabados sin que la base lo viera. Si la
   * están leyendo, no cambia nada y se intenta después.
   */
  const claimUnread = async (client: PoolClient, schema: string, table: string): Promise<void> => {
    const there = await client.query<{ present: boolean }>(
      "select to_regclass(format('%I.%I', $1::text, $2::text)) is not null as present",
      [schema, table],
    );
    if (there.rows[0]?.present !== true) return;
    try {
      await client.query(`lock table ${q(schema)}.${q(table)} in access exclusive mode nowait`);
    } catch (error) {
      if (sqlStateOf(error) !== "55P03") throw error;
      throw new AppError("conflict", "The table is being read", {
        details: { reason: "table_busy" },
      });
    }
  };
  /**
   * Abre una transacción de la app que espera a lo más el plazo por un candado o una tabla.
   *
   * Siempre en `read committed`, diga lo que diga la base o el rol (ADR 0069). Lo que se decide
   * aquí adentro (si la fila todavía nombra una carga, si la conexión se borró) se lee después de
   * tomar el candado, y tiene que ver lo que confirmó quien lo tenía antes. En `repeatable read`
   * la foto se toma con la primera sentencia, que es la que pide el candado, antes de esperarlo:
   * una carga vería una fila que la baja ya quitó y dejaría su tabla sin fila.
   */
  const begin = async (client: PoolClient) => {
    await client.query("begin isolation level read committed");
    await client.query(`set local lock_timeout = ${lockTimeoutMs}`);
  };

  /** Corre algo en una transacción de la app, con los candados que se le dicen, en ese orden. */
  const inTransaction = async <T>(
    names: readonly string[],
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> => {
    await ensureStoreTables();
    const client = await pool.connect();
    try {
      await begin(client);
      for (const name of names) await lock(client, name);
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  /**
   * El número de la carga que escribió una tabla del lugar de una conexión. Va como comentario de
   * la tabla: cambia con ella en la misma transacción y se va con ella. Vacío si la tabla no
   * viene de una carga de la cuenta.
   */
  const loadOf = async (
    db: Queryable,
    schema: string,
    table: string,
  ): Promise<{ exists: boolean; load: string | null }> => {
    const found = await db.query<{ load: string | null }>(
      `select obj_description(c.oid, 'pg_class') as load
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`,
      [schema, table],
    );
    const row = found.rows[0];
    return row === undefined ? { exists: false, load: null } : { exists: true, load: row.load };
  };
  /** Anota en la tabla el número de la carga que la escribió, o la marca de que no se sabe. */
  const noteLoad = async (
    client: PoolClient,
    schema: string,
    table: string,
    loadId: string,
  ): Promise<void> => {
    // Un uuid ya revisado o la marca fija: no trae nada que escapar.
    await client.query(`comment on table ${q(schema)}.${q(table)} is '${loadId}'`);
  };

  /**
   * Pasa una tabla del esquema anterior del espacio al de la conexión, si la cuenta dice que es
   * suya. Todo en una transacción, con el candado del espacio (el que toma el código anterior al
   * cambiar o quitar una tabla) y el de la conexión: la dueña se decide adentro, con la tabla
   * quieta. Leída antes, una instancia con el código anterior podría dejar bajo ese nombre la
   * tabla de otra conexión, y se pasaría al esquema equivocado.
   *
   * `alter table … set schema` cambia la tabla de lugar sin copiar una fila: o queda en el
   * esquema nuevo con todas, o queda donde estaba.
   *
   * **Si la conexión ya tiene una con ese nombre**, decide el número de carga, que la tabla de la
   * conexión lleva anotado (`loadOf`):
   * - la fila está lista con ese mismo número: describe la tabla de la conexión. La del espacio
   *   es ajena (una carga vieja que terminó tarde, por ejemplo) y no se toca;
   * - la fila está lista con otro número: esa carga no la terminó este código, que anota el suyo
   *   al poner la tabla y solo la pone si la fila todavía lo nombra. La terminó una instancia con
   *   el código anterior, y su tabla es la del espacio: reemplaza a la de la conexión, en la misma
   *   transacción;
   * - la fila no está lista, o la tabla de la conexión no lleva número (una base restaurada sin
   *   comentarios): no se puede saber. Tomar el nombre para una carga pisa el número de la
   *   anterior, así que la fila ya no dice cuál de las dos fue la última que terminó. No se toca
   *   ninguna: la conexión sigue leyendo la suya y la cola avisa (`legacy_unsettled`).
   *
   * Con el espacio ya retirado no pasa nada: lo que aparezca allá lo puso el código anterior, que
   * no debería estar corriendo, y lo decide quien opera (`legacy_reappeared`).
   */
  const moveLegacyTable = (
    owner: StoreOwner,
    legacy: StorePlace,
    place: StorePlace,
    table: string,
  ): Promise<"moved" | "replaced" | "skipped"> =>
    inTransaction([owner.workspaceId, connectionLock(owner.connectionId)], async (client) => {
      if (await isGone(client, owner.connectionId)) return "skipped";
      if (await isRetired(client, owner.workspaceId)) return "skipped";
      if (!(await hasTable(client, legacy.schema, table))) return "skipped";
      const account = await client.query<{ status: string; load: string | null }>(
        `select m.status::text as status, m.load_id::text as load from materialization m
         where m.workspace_id = $1 and m.table_name = $2 and m.connection_id = $3 and ${LOADED}`,
        [owner.workspaceId, table, owner.connectionId],
      );
      const row = account.rows[0];
      if (row === undefined) return "skipped";
      // El número de la carga que la fila describe, si describe alguna terminada.
      const described =
        row.status === "ready" && row.load !== null && isUuid(row.load) ? row.load : null;
      await client.query(`create schema if not exists ${q(place.schema)}`);
      const current = await loadOf(client, place.schema, table);
      if (current.exists) {
        if (described === null || current.load === null || current.load === described) {
          return "skipped";
        }
        await client.query(`drop table ${q(place.schema)}.${q(table)}`);
      }
      await client.query(
        `alter table ${q(legacy.schema)}.${q(table)} set schema ${q(place.schema)}`,
      );
      await noteLoad(client, place.schema, table, described ?? UNKNOWN_LOAD);
      // La tabla se lleva sus permisos: el rol anterior deja de leerla, y el de la conexión la lee
      // si ya existe (si no, `prepare` le da todas las de su esquema al crearlo).
      if (await hasRole(client, legacy.role)) {
        await client.query(`revoke all on ${q(place.schema)}.${q(table)} from ${q(legacy.role)}`);
      }
      if (await hasRole(client, place.role)) {
        await client.query(`grant select on ${q(place.schema)}.${q(table)} to ${q(place.role)}`);
      }
      return current.exists ? "replaced" : "moved";
    });

  /**
   * Los candados para cambiar o quitar una tabla de una conexión. Si en el esquema anterior del
   * espacio hay una con ese nombre, va también el del espacio, que es el que cuida ese esquema
   * (también para el código anterior). Se mira antes de abrir la transacción, para no hacer
   * esperar por el espacio a quien no tiene nada allá, y se vuelve a mirar adentro.
   */
  const tableLocks = async (
    owner: StoreOwner,
    legacy: StorePlace,
    table: string,
  ): Promise<string[]> =>
    (await hasTable(pool, legacy.schema, table))
      ? [owner.workspaceId, connectionLock(owner.connectionId)]
      : [connectionLock(owner.connectionId)];

  /**
   * Quita la copia que quedó en el esquema anterior del espacio de una tabla que la conexión
   * carga o quita, si el nombre es suyo según la cuenta. Así lo hacía el formato anterior (cargar
   * y quitar borraban la tabla de ese nombre) y así ninguna copia queda atrás: ni una que una
   * instancia con el código anterior dejó después de la conversión, ni una sin fila cuyo nombre
   * esta conexión tomó. Sin el candado del espacio no se toca nada.
   *
   * Con el espacio ya retirado, solo se quita una que quedó al retirar (lleva la nota): una sin la
   * nota la puso después una instancia con el código anterior, y esa la decide quien opera.
   */
  const dropLegacyCopy = async (
    client: PoolClient,
    locked: readonly string[],
    owner: StoreOwner,
    legacy: StorePlace,
    table: string,
  ): Promise<void> => {
    if (!locked.includes(owner.workspaceId)) return;
    const copy = await loadOf(client, legacy.schema, table);
    if (!copy.exists) return;
    if (copy.load !== RETIRED_NOTE && (await isRetired(client, owner.workspaceId))) return;
    const mine = await client.query(
      "select 1 from materialization where workspace_id = $1 and table_name = $2 and connection_id = $3",
      [owner.workspaceId, table, owner.connectionId],
    );
    if ((mine.rowCount ?? 0) === 0) return;
    await client.query(`drop table ${q(legacy.schema)}.${q(table)}`);
    logger.info("materialization.legacy_copy_dropped", { ...owner });
  };

  /** Pasa a su esquema las tablas de una conexión que siguen en el del espacio. */
  const convertConnection = async (owner: StoreOwner): Promise<ConnectionConversion> => {
    const legacy = await legacyPlaceOf(owner.workspaceId);
    if (!(await legacyOpen(owner.workspaceId, legacy))) return { moved: 0, replaced: 0 };
    const place = await placeOf(owner);
    const found = await pool.query<{ name: string }>(LEGACY_OWNED_SQL, [
      legacy.schema,
      owner.workspaceId,
      owner.connectionId,
    ]);
    let moved = 0;
    let replaced = 0;
    for (const { name } of found.rows) {
      const outcome = await moveLegacyTable(owner, legacy, place, name);
      if (outcome !== "skipped") moved += 1;
      if (outcome === "replaced") replaced += 1;
    }
    if (moved > 0) {
      logger.info("materialization.legacy_moved", { ...owner, tables: moved });
    }
    if (replaced > 0) {
      // Una instancia con el código anterior recargó una tabla que ya se había pasado: su carga
      // es la que vale, y reemplazó a la de antes.
      logger.warn("materialization.legacy_replaced", { ...owner, tables: replaced });
    }
    return { moved, replaced };
  };

  /**
   * La conversión de una conexión, hecha antes de cualquier operación sobre ella. Se repite cada
   * tanto, como `prepare`: una instancia con el código anterior pudo dejar algo después.
   */
  const ensureConverted = (owner: StoreOwner, again = false): Promise<ConnectionConversion> => {
    if (closed) throw new AppError("internal", "The materialization store is closed");
    const id = checkOwner(owner);
    const known = converted.get(id.connectionId);
    if (known && !again && now() - known.at < RECHECK_EVERY_MS) return known.done;
    const done = convertConnection(id).catch((error: unknown) => {
      const state = sqlStateOf(error);
      logger.error("materialization.convert_failed", {
        ...id,
        sqlState: state,
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
      throw isAppError(error) ? error : unavailable("cannot_convert");
    });
    const entry = { at: now(), done };
    converted.set(id.connectionId, entry);
    done.catch(() => {
      if (converted.get(id.connectionId) === entry) converted.delete(id.connectionId);
    });
    return done;
  };

  /**
   * Antes de cada lectura de una sesión: si en el esquema anterior del espacio hay algo de esta
   * conexión, pasa primero. `ready` ya convierte al preparar, pero lo recuerda una hora, y en ese
   * rato una instancia con el código anterior puede cargar o recargar una tabla allá. Sin esto la
   * sesión leería la carga de antes (o no encontraría la tabla) con la cuenta diciendo otra cosa,
   * y la caché de resultados guardaría eso bajo la huella de la carga nueva. Se mira en cada
   * lectura y no al abrir la sesión, porque quien usa la caché lee la huella entre las dos
   * (`query-run.ts`): si la huella ya es la de la carga nueva, esa carga ya está en la base
   * cuando se mira aquí, y lo que se lee es lo suyo.
   *
   * Cuesta una consulta al catálogo por lectura, y nada más mientras el espacio no tenga su
   * esquema anterior: una instalación que nació con este formato nunca lo tiene. Con el esquema
   * ya retirado, dos más (si existe la tabla de las retiradas, y la marca).
   *
   * No espera más que el plazo de la lectura (`timeoutMs`), ni después de cancelada: ni por una
   * conexión del pool de la app ni por la conversión, que a su vez espera a lo más el plazo de
   * los candados. Lo que quede corriendo termina solo, en su transacción.
   */
  const convertBeforeRead = async (
    owner: StoreOwner,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<void> => {
    signal.throwIfAborted();
    const deadline = AbortSignal.timeout(
      Number.isFinite(timeoutMs) ? Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(timeoutMs))) : 1,
    );
    const either = AbortSignal.any([signal, deadline]);
    /** Arranca un paso solo si todavía hay quien lo espere: ninguna promesa queda suelta. */
    const step = <T>(work: () => Promise<T>): Promise<T> => {
      either.throwIfAborted();
      return untilAborted(work(), either, () => {});
    };
    const pending = async (): Promise<boolean> => {
      const legacy = await legacyPlaceOf(owner.workspaceId);
      if (!(await legacyOpen(owner.workspaceId, legacy))) return false;
      const found = await pool.query(LEGACY_OWNED_SQL, [
        legacy.schema,
        owner.workspaceId,
        owner.connectionId,
      ]);
      return (found.rowCount ?? 0) > 0;
    };
    try {
      if (await step(pending)) await step(() => ensureConverted(owner, true));
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (deadline.aborted) throw new SourceError("timeout", "The query took too long");
      throw isAppError(error) ? error : toStoreError(error);
    }
  };

  /**
   * Prepara un lugar: el rol (con su clave), su esquema y sus permisos, y el
   * esquema de las cargas. Se puede correr las veces que haga falta: deja todo igual. Vuelve a
   * dar los permisos que una restauración pierde (las copias se restauran sin permisos) y
   * después comprueba que el rol está aislado. Una conexión cuyo lugar se borró no se prepara.
   */
  const prepare = async (owner: StorePlaceOwner): Promise<StorePlace> => {
    const place = await placeOf(owner);
    const { schema, role } = place;
    const database = await currentDatabase();
    const verifier = verifierOf(role);
    const failed = (error: unknown): AppError => {
      // Si las tablas con que la app se ordena ya no están (una restauración), se crean de nuevo
      // en el intento que sigue.
      storeTables = undefined;
      const state = sqlStateOf(error);
      logger.error("materialization.prepare_failed", {
        ...owner,
        role,
        sqlState: state,
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
      return unavailable(state === "42501" ? "cannot_create_roles" : "cannot_prepare");
    };
    try {
      await ensureStoreTables();
    } catch (error) {
      throw failed(error);
    }
    const client = await pool.connect();
    try {
      await begin(client);
      await lock(client, STORE_LOCK);
      await lock(client, placeLock(owner));
      if (await isPlaceGone(client, owner)) {
        await client.query("rollback");
        throw connectionGone();
      }
      if (!(await hasRole(client, role))) {
        await client.query(
          `create role ${q(role)} with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password '${verifier}'`,
        );
      } else {
        // Sin tocar los atributos que solo cambia un superusuario: si alguien se los dio, la
        // comprobación de abajo lo encuentra.
        await client.query(`alter role ${q(role)} with login password '${verifier}'`);
      }
      await client.query(`alter role ${q(role)} set default_transaction_read_only = on`);
      await client.query(`comment on role ${q(role)} is '${ROLE_COMMENT}'`);
      await client.query(`create schema if not exists ${q(schema)}`);
      await client.query(`create schema if not exists ${q(LOAD_SCHEMA)}`);
      await client.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
      await client.query(`grant select on all tables in schema ${q(schema)} to ${q(role)}`);
      const connect = await client.query<{ ok: boolean }>(
        "select has_database_privilege($1, current_database(), 'CONNECT') as ok",
        [role],
      );
      if (connect.rows[0]?.ok !== true) {
        await client.query(`grant connect on database ${q(database)} to ${q(role)}`);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      if (isAppError(error)) throw error;
      throw failed(error);
    } finally {
      client.release();
    }
    const problems = await isolationProblems(pool, {
      role,
      schema,
      isOtherStoreSchema: (name) => name.startsWith(STORE_SCHEMA_PREFIX) && name !== schema,
    });
    if (problems.length > 0) {
      logger.error("materialization.store_not_isolated", { ...owner, role, problems });
      throw notIsolated();
    }
    return place;
  };

  /** Cuándo se comprobó el aislamiento de cada credencial de un dataset encadenado. */
  const readingChecked = new Map<string, number>();

  /** Si la credencial ya puede leer exactamente lo que se le pide. */
  const canRead = async (place: StorePlace, owner: SavedReadingOwner): Promise<boolean> => {
    if (!(await hasRole(pool, place.role))) return false;
    const tables = owner.sources.flatMap((s) => s.columns.map(() => s.table));
    const columns = owner.sources.flatMap((s) => s.columns);
    try {
      const found = await pool.query<{ ok: boolean }>(
        `select has_schema_privilege($1, $2, 'USAGE') and has_database_privilege($1, current_database(), 'CONNECT')
           and bool_and(coalesce(has_column_privilege($1, to_regclass(format('%I.%I', $2::text, t.tbl)), t.col, 'SELECT'), false)) as ok
         from unnest($3::text[], $4::text[]) as t(tbl, col)`,
        [place.role, place.schema, tables, columns],
      );
      return found.rows[0]?.ok === true;
    } catch (error) {
      // El esquema todavía no existe: preparar dice qué falta.
      if (sqlStateOf(error) === "3F000") return false;
      throw toStoreError(error);
    }
  };

  /**
   * La credencial de un dataset encadenado: leer esas columnas de esas copias, y comprobarlo. Los
   * permisos solo se agregan: otra sesión que todavía lee la copia anterior no los pierde, y la
   * copia retirada se los lleva al borrarse.
   */
  const prepareReading = async (place: StorePlace, owner: SavedReadingOwner): Promise<void> => {
    const { schema, role } = place;
    const database = await currentDatabase();
    const verifier = verifierOf(role);
    const note = `${READING_NOTE}${database}/${owner.workspaceId}/${owner.readingOf}${READING_NOTE_END}`;
    const failed = (error: unknown): AppError => {
      storeTables = undefined;
      const state = sqlStateOf(error);
      logger.error("materialization.prepare_failed", {
        workspaceId: owner.workspaceId,
        datasetId: owner.readingOf,
        role,
        sqlState: state,
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
      return unavailable(state === "42501" ? "cannot_create_roles" : "cannot_prepare");
    };
    try {
      await ensureStoreTables();
    } catch (error) {
      throw failed(error);
    }
    const client = await pool.connect();
    try {
      await begin(client);
      await lock(client, STORE_LOCK);
      await lock(client, savedLock(owner.workspaceId));
      // Con el candado del lugar ninguna copia se pone ni se quita: lo que está, sigue.
      for (const source of owner.sources) {
        const found = await client.query<{ present: boolean }>(
          "select to_regclass(format('%I.%I', $1::text, $2::text)) is not null as present",
          [schema, source.table],
        );
        if (found.rows[0]?.present !== true) throw copyGone(source.table);
      }
      if (!(await hasRole(client, role))) {
        await client.query(
          `create role ${q(role)} with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password '${verifier}'`,
        );
      } else {
        await client.query(`alter role ${q(role)} with login password '${verifier}'`);
      }
      await client.query(`alter role ${q(role)} set default_transaction_read_only = on`);
      await client.query(`comment on role ${q(role)} is ${client.escapeLiteral(note)}`);
      await client.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
      for (const source of owner.sources) {
        await client.query(
          `grant select (${source.columns.map(q).join(", ")}) on ${q(schema)}.${q(source.table)} to ${q(role)}`,
        );
      }
      const connect = await client.query<{ ok: boolean }>(
        "select has_database_privilege($1, current_database(), 'CONNECT') as ok",
        [role],
      );
      if (connect.rows[0]?.ok !== true) {
        await client.query(`grant connect on database ${q(database)} to ${q(role)}`);
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      if (isAppError(error)) throw error;
      throw failed(error);
    } finally {
      client.release();
    }
    const problems = await isolationProblems(pool, {
      role,
      schema,
      isOtherStoreSchema: (name) => name.startsWith(STORE_SCHEMA_PREFIX) && name !== schema,
      columnsInside: [...new Set(owner.sources.flatMap((source) => source.columns))],
    });
    if (problems.length > 0) {
      logger.error("materialization.store_not_isolated", {
        workspaceId: owner.workspaceId,
        datasetId: owner.readingOf,
        role,
        problems,
      });
      throw notIsolated();
    }
    readingChecked.set(role, now());
  };

  const openReading = async (
    requested: SavedReadingOwner,
    signal: AbortSignal | undefined,
  ): Promise<StoreSession> => {
    if (closed) throw new AppError("internal", "The materialization store is closed");
    const owner = checkReadingOwner(requested);
    const place = await untilAborted(readingPlaceOf(owner), signal, () => {});
    const ready = async (again: boolean): Promise<void> => {
      const checked = readingChecked.get(place.role);
      const fresh = checked !== undefined && now() - checked < RECHECK_EVERY_MS;
      if (!again && fresh && (await canRead(place, owner))) return;
      await prepareReading(place, owner);
    };
    await untilAborted(ready(false), signal, () => {});
    const connect = () => readerPool.acquire(place.role, signal, owner.workspaceId);
    let acquired: AcquiredReaderClient;
    try {
      acquired = await connect();
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!isAuthFailure(error)) throw toStoreError(error);
      await ready(true);
      try {
        acquired = await connect();
      } catch (again) {
        if (signal?.aborted) throw signal.reason;
        throw toStoreError(again);
      }
    }
    return createStoreSession(acquired.client, place.schema, acquired.release);
  };

  /** La nota de cada credencial de un dataset encadenado de esta base. */
  const readingRoles = async (): Promise<{ role: string; ref: ReadingRef }[]> => {
    const database = await currentDatabase();
    const prefix = `${READING_NOTE}${database}/`;
    const found = await pool.query<{ role: string; note: string }>(
      `select r.rolname as role, d.description as note
         from pg_roles r join pg_shdescription d on d.objoid = r.oid and d.classoid = 'pg_authid'::regclass
        where starts_with(r.rolname, $1) and starts_with(d.description, $2)`,
      [READER_ROLE_PREFIX, prefix],
    );
    return found.rows.flatMap(({ role, note }) => {
      const [workspaceId, datasetId] = note
        .slice(prefix.length, note.length - READING_NOTE_END.length)
        .split("/");
      return workspaceId && datasetId ? [{ role, ref: { workspaceId, datasetId } }] : [];
    });
  };

  /**
   * Quita una credencial de lectura, con lo que se le dio. Con `idleOnly`, solo si ya no lee
   * ninguna columna de ninguna tabla: se mira con el candado del espacio, así ninguna que se esté
   * preparando se va a medias.
   */
  const dropReadingRole = async (
    role: string,
    workspaceId: string,
    idleOnly: boolean,
  ): Promise<boolean> => {
    const database = await currentDatabase();
    const schema = savedSchemaOf(workspaceId);
    try {
      await ensureStoreTables();
      return await inTransaction([STORE_LOCK, savedLock(workspaceId)], async (client) => {
        if (!(await hasRole(client, role))) return false;
        const there = await hasSchema(client, schema);
        if (idleOnly && there) {
          const reads = await client.query<{ reads: boolean }>(
            `select exists(
               select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = $1 and c.relkind = 'r'
                  and has_any_column_privilege($2, c.oid, 'SELECT')
             ) as reads`,
            [schema, role],
          );
          if (reads.rows[0]?.reads !== false) return false;
        }
        readingChecked.delete(role);
        await readerPool.evictRole(role);
        if (there) {
          await client.query(`revoke all on all tables in schema ${q(schema)} from ${q(role)}`);
          await client.query(`revoke all on schema ${q(schema)} from ${q(role)}`);
        }
        await client.query(`revoke all on database ${q(database)} from ${q(role)}`);
        await client.query(`drop role ${q(role)}`);
        return true;
      });
    } catch (error) {
      throw toStoreError(error);
    }
  };

  const dropReading = async (reading: ReadingRef): Promise<void> => {
    const workspaceId = checkWorkspaceId(reading.workspaceId);
    const datasetId = checkId(reading.datasetId, "invalid_dataset");
    for (const { role, ref } of await readingRoles()) {
      if (ref.workspaceId !== workspaceId || ref.datasetId !== datasetId) continue;
      await dropReadingRole(role, workspaceId, false);
    }
  };

  const dropIdleReadings = async (): Promise<number> => {
    let dropped = 0;
    for (const { role, ref } of await readingRoles()) {
      if (await dropReadingRole(role, ref.workspaceId, true)) dropped += 1;
    }
    return dropped;
  };

  /**
   * Un lugar convertido (el de una conexión), preparado y comprobado. Se repite cada tanto, o
   * cuando se pide.
   */
  const ready = (owner: StorePlaceOwner, again = false): Promise<StorePlace> => {
    if (closed) throw new AppError("internal", "The materialization store is closed");
    const id = checkPlaceOwner(owner);
    const key = placeLock(id);
    const known = prepared.get(key);
    if (known && !again && now() - known.at < RECHECK_EVERY_MS) return known.place;
    const place = isSaved(id) ? prepare(id) : ensureConverted(id, again).then(() => prepare(id));
    const entry = { at: now(), place };
    prepared.set(key, entry);
    place.catch(() => {
      if (prepared.get(key) === entry) prepared.delete(key);
    });
    return place;
  };

  /** Borra las cargas que quedaron a medias hace mucho (un proceso que se cayó cargando). */
  const sweep = async (): Promise<void> => {
    if (now() - lastSweep < SWEEP_EVERY_MS) return;
    lastSweep = now();
    try {
      const found = await pool.query<{ name: string }>(
        `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = $1 and c.relkind = 'r'`,
        [LOAD_SCHEMA],
      );
      for (const { name } of found.rows) {
        if (!LOAD_TABLE.test(name)) continue;
        const hex = name.slice(2);
        const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        let startedAt: number;
        try {
          startedAt = uuidv7Time(id);
        } catch {
          continue;
        }
        if (now() - startedAt > STALE_LOAD_MS) {
          await pool.query(`drop table if exists ${q(LOAD_SCHEMA)}.${q(name)}`);
        }
      }
    } catch (error) {
      logger.warn("materialization.sweep_failed", {
        sourceMessage: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const replaceTable = async (request: ReplaceTableRequest): Promise<ReplaceTableResult> => {
    const { table, signal, account, positionColumn, maxBytes } = request;
    const owner = checkPlaceOwner(request);
    const loadId =
      request.loadId === undefined ? undefined : checkId(request.loadId, "invalid_load");
    if (loadId !== undefined && isSaved(owner)) {
      // El número de carga es de la cuenta de las conexiones (`materialization`).
      throw new AppError("validation_failed", "The load is not valid", {
        details: { reason: "invalid_load" },
      });
    }
    checkTableName(table, isReservedTable);
    // La posición de cada fila va como una columna más, al final.
    const columns: readonly StoreColumn[] =
      positionColumn === undefined
        ? request.columns
        : [...request.columns, { name: positionColumn, type: "integer" }];
    checkColumns(request.columns, isReservedColumn);
    if (positionColumn !== undefined) checkColumns(columns, isReservedColumn);
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) {
      throw new AppError("validation_failed", "The size limit is not valid", {
        details: { reason: "invalid_max_bytes" },
      });
    }
    const maxRows = request.maxRows ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(maxRows) || maxRows < 0) {
      throw new AppError("validation_failed", "The row limit is not valid", {
        details: { reason: "invalid_max_rows" },
      });
    }
    signal?.throwIfAborted();
    const place = await ready(owner);
    await sweep();

    const loadName = `l_${uuidv7().replaceAll("-", "")}`;
    const staging = `${q(LOAD_SCHEMA)}.${q(loadName)}`;
    const loader = createLoader(columns);
    let created = false;
    /** El error del paso de la cuenta sigue tal cual: es de quien llama, no del almacén. */
    let accountFailure: { readonly error: unknown } | undefined;
    /** Falló quien entrega las filas: su error sigue tal cual, no es del almacén. */
    let sourceFailed = false;
    const batches = batchesOf(request.rows);
    /** El lote siguiente, sin dejar de escuchar la cancelación aunque la fuente no conteste. */
    const nextBatch = async () => {
      try {
        return await untilAborted(batches.next(), signal, () => {});
      } catch (error) {
        if (!signal?.aborted) sourceFailed = true;
        throw error;
      }
    };
    try {
      let rowCount = 0;
      let bytes: number | undefined;
      /** Mide lo cargado contra el tope, con sus índices y sus valores largos. */
      const measure = async () => {
        if (maxBytes === undefined) return;
        const size = await pool.query<{ bytes: string }>(
          "select pg_total_relation_size($1::regclass)::text as bytes",
          [staging],
        );
        bytes = Number(size.rows[0]?.bytes ?? 0);
        if (bytes > maxBytes) throw tooLarge(maxBytes);
      };
      const flush = async () => {
        const { sql, values, widened } = loader.take();
        if (!created) {
          await pool.query(`create table ${staging} (${loader.definition()})`);
          created = true;
        } else {
          // Una columna de fechas y horas vacía hasta ahora, que resultó ser de instantes.
          for (const index of widened) {
            const name = q(columns[index]?.name ?? "");
            await pool.query(
              `alter table ${staging} alter column ${name} type ${INSTANT.sourceType} using null`,
            );
          }
        }
        if (values !== undefined) await pool.query(`insert into ${staging} ${sql}`, values);
        await measure();
      };
      for (;;) {
        signal?.throwIfAborted();
        const next = await nextBatch();
        if (next.done) break;
        for (const row of next.value) {
          rowCount += 1;
          if (rowCount > maxRows) {
            throw new SourceError("limit_exceeded", "The source has more rows than allowed", {
              sourceMessage: `More than ${maxRows} rows`,
            });
          }
          loader.add(positionColumn === undefined ? row : [...row, rowCount], created);
          if (loader.full()) await flush();
        }
      }
      signal?.throwIfAborted();
      await flush();
      if (positionColumn !== undefined) {
        await pool.query(`create unique index on ${staging} (${q(positionColumn)})`);
        await measure();
      }
      await pool.query(`analyze ${staging}`);
      signal?.throwIfAborted();
      const legacyPlace = isSaved(owner) ? null : await legacyPlaceOf(owner.workspaceId);
      const swapLocks =
        isSaved(owner) || legacyPlace === null
          ? [placeLock(owner)]
          : await tableLocks(owner, legacyPlace, table);
      const loaded: ReplaceTableResult = {
        rowCount,
        columns: loader.stored().slice(0, request.columns.length),
        ...(bytes === undefined ? {} : { bytes }),
      };
      await inTransaction(swapLocks, async (client) => {
        // El lugar pudo borrarse mientras se cargaba: la tabla no se pone donde nadie la quitaría.
        if (await isPlaceGone(client, owner)) throw connectionGone();
        // Una carga de la cuenta pone su tabla solo si la fila todavía la nombra. Si otra tomó el
        // nombre mientras esta corría, manda la otra: esta no deja una tabla que la fila no
        // describe, y el número que cada tabla lleva anotado es siempre el de una carga que era
        // la de la fila al ponerla.
        if (loadId !== undefined && !isSaved(owner)) {
          const named = await client.query(
            "select 1 from materialization where workspace_id = $1 and table_name = $2 and connection_id = $3 and load_id = $4",
            [owner.workspaceId, table, owner.connectionId, loadId],
          );
          if ((named.rowCount ?? 0) === 0) throw superseded();
        }
        // Esta carga reemplaza a la tabla, esté donde esté: también a una copia en el esquema
        // anterior del espacio.
        if (!isSaved(owner) && legacyPlace !== null) {
          await dropLegacyCopy(client, swapLocks, owner, legacyPlace, table);
        }
        await client.query(`alter table ${staging} set schema ${q(place.schema)}`);
        await client.query(`drop table if exists ${q(place.schema)}.${q(table)}`);
        await client.query(`alter table ${q(place.schema)}.${q(loadName)} rename to ${q(table)}`);
        await client.query(`grant select on ${q(place.schema)}.${q(table)} to ${q(place.role)}`);
        if (loadId !== undefined) await noteLoad(client, place.schema, table, loadId);
        // La fila de la cuenta queda al día en esta misma transacción, con el mismo candado: se
        // confirman las dos o ninguna (ADR 0069). Va al final, después del cambio de tabla, que
        // es donde se espera a quien la lee: la fila no queda tomada mientras tanto.
        if (account !== undefined) {
          try {
            await account(drizzle(client, { schema: accountSchema }), loaded);
          } catch (error) {
            accountFailure = { error };
            throw error;
          }
        }
      });
      created = false;
      return loaded;
    } catch (error) {
      // Se avisa a la fuente que no se leerá más, sin esperarla: puede estar sin contestar.
      if (!sourceFailed) batches.return?.().catch(() => {});
      if (accountFailure !== undefined && error === accountFailure.error) throw error;
      if (sourceFailed || (signal?.aborted && error === signal.reason)) throw error;
      const state = sqlStateOf(error);
      // Un valor que la base no aceptó para su tipo: un entero fuera de rango, un año cero.
      if (state?.startsWith("22")) throw rejectedValue(state);
      throw toStoreError(error);
    } finally {
      if (created) {
        await pool.query(`drop table if exists ${staging}`).catch((error: unknown) => {
          logger.warn("materialization.cleanup_failed", {
            sourceMessage: error instanceof Error ? error.message : undefined,
          });
        });
      }
    }
  };

  /** Lo que queda del lugar anterior de un espacio: si tiene su rol y cuántas tablas con dueña. */
  const legacyLeft = async (
    db: Queryable,
    ws: string,
    place: StorePlace,
  ): Promise<{
    schema: boolean;
    role: boolean;
    owned: number;
    unsettled: number;
    total: number;
  }> => {
    const schema = await hasSchema(db, place.schema);
    const role = await hasRole(db, place.role);
    if (!schema) return { schema, role, owned: 0, unsettled: 0, total: 0 };
    const left = await db.query<{ owned: number; unsettled: number; total: number }>(
      LEGACY_LEFT_SQL,
      [place.schema, ws],
    );
    return {
      schema,
      role,
      owned: left.rows[0]?.owned ?? 0,
      unsettled: left.rows[0]?.unsettled ?? 0,
      total: left.rows[0]?.total ?? 0,
    };
  };

  /** El espacio de un esquema del formato anterior (`mixto_data_` y su identificador sin guiones). */
  const workspaceOfSchema = (name: string): string => {
    const hex = name.slice(STORE_SCHEMA_PREFIX.length);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };

  const legacy: LegacyStoreFormat = {
    async workspaces() {
      const schemas = await pool.query<{ name: string }>(
        `select nspname::text as name from pg_namespace where nspname ~ '^mixto_data_[0-9a-f]{32}$' order by 1`,
      );
      // Solo lee: una instalación que nunca usó el almacén no tiene la tabla, y no se le crea.
      const marks = (await hasRetiredTable(pool))
        ? await pool.query<{ id: string }>(
            `select workspace_id::text as id from ${retired} order by 1`,
          )
        : { rows: [] };
      const retiredIds = new Set(marks.rows.map((row) => row.id));
      const all = new Set<string>(retiredIds);
      for (const { name } of schemas.rows) {
        if (LEGACY_SCHEMA_PATTERN.test(name)) all.add(workspaceOfSchema(name));
      }
      const pending: string[] = [];
      for (const ws of [...all].sort()) {
        // Sin retirar: la cola lo convierte y lo retira.
        if (!retiredIds.has(ws)) {
          pending.push(ws);
          continue;
        }
        // Ya retirado: solo vuelve si apareció de nuevo el código anterior, para que la cola lo
        // diga. Lo que quedó sin dueña al retirarlo no lo trae de vuelta.
        const seen = await traceOf(pool, await legacyPlaceOf(ws));
        if (seen.role || seen.tables > 0) pending.push(ws);
      }
      return pending;
    },

    async convert(workspaceId) {
      const ws = checkWorkspaceId(workspaceId);
      const place = await legacyPlaceOf(ws);
      if (await isRetired(pool, ws)) {
        // Nada pasa de un esquema ya retirado. Si el código anterior volvió a escribir, es un
        // error que quien opera tiene que ver: no se toca ninguna de las dos copias.
        const seen = await traceOf(pool, place);
        if (seen.role || seen.tables > 0) throw reappeared(ws, seen);
        return { moved: 0, replaced: 0, unsettled: 0 };
      }
      if (!(await hasSchema(pool, place.schema))) return { moved: 0, replaced: 0, unsettled: 0 };
      const owners = await pool.query<{ id: string }>(LEGACY_OWNERS_SQL, [place.schema, ws]);
      let moved = 0;
      let replaced = 0;
      for (const { id } of owners.rows) {
        const done = await ensureConverted({ workspaceId: ws, connectionId: id }, true);
        moved += done.moved;
        replaced += done.replaced;
      }
      const { unsettled } = await legacyLeft(pool, ws, place);
      if (unsettled > 0) {
        // Dos copias con el mismo nombre y nada que diga cuál vale: no se tocó ninguna.
        logger.warn("materialization.legacy_unsettled", { workspaceId: ws, tables: unsettled });
      }
      return { moved, replaced, unsettled };
    },

    async retire(workspaceId) {
      const ws = checkWorkspaceId(workspaceId);
      const place = await legacyPlaceOf(ws);
      const database = await currentDatabase();
      await readerPool.evictRole(place.role);
      try {
        return await inTransaction([STORE_LOCK, ws], async (client): Promise<LegacyRetirement> => {
          const left = await legacyLeft(client, ws, place);
          if (await isRetired(client, ws)) {
            const seen = await traceOf(client, place);
            if (seen.role || seen.tables > 0) throw reappeared(ws, seen);
            return { retired: true, orphans: left.total, removed: false };
          }
          // Mientras quede una tabla con dueña, o una de la que no se sabe cuál copia vale, el
          // lugar sigue: la conversión todavía tiene algo que hacer allá.
          const pending = left.owned + left.unsettled;
          if (pending > 0) return { retired: false, pending };
          if (!left.schema && !left.role) return { retired: true, orphans: 0, removed: false };
          if (left.role) {
            // Sin `drop owned`: borraría lo que el rol tuviera a su nombre. Se le quita cada
            // permiso que el formato anterior le dio; si tiene algo más, la base no deja borrarlo
            // y queda en el registro.
            if (left.schema) {
              await client.query(
                `revoke all on all tables in schema ${q(place.schema)} from ${q(place.role)}`,
              );
              await client.query(`revoke all on schema ${q(place.schema)} from ${q(place.role)}`);
            }
            await client.query(`revoke all on database ${q(database)} from ${q(place.role)}`);
            await client.query(`drop role ${q(place.role)}`);
          }
          // Sin `cascade`: el esquema se borra solo si quedó vacío. Lo que no tiene dueña se
          // queda, con la nota de la retirada: lo que aparezca después sin ella lo puso otro.
          if (left.schema && left.total === 0) {
            await client.query(`drop schema ${q(place.schema)}`);
          } else if (left.schema) {
            const kept = await client.query<{ name: string }>(
              `select c.relname::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = $1 and c.relkind in ('r', 'p') and pg_get_userbyid(c.relowner) = current_user`,
              [place.schema],
            );
            for (const { name } of kept.rows) {
              // Una nota fija: no trae nada que escapar.
              await client.query(
                `comment on table ${q(place.schema)}.${q(name)} is '${RETIRED_NOTE}'`,
              );
            }
          }
          await client.query(`insert into ${retired} (workspace_id) values ($1)`, [ws]);
          return { retired: true, orphans: left.total, removed: true };
        });
      } catch (error) {
        throw toStoreError(error);
      }
    },
  };

  const store: PostgresMaterializationStore = {
    dialect: POSTGRES_STORE_DIALECT,
    capabilities: POSTGRES_STORE_CAPABILITIES,
    placeOf,
    legacyPlaceOf,
    replaceTable,

    async dropTable(owner, table, dropOptions: DropTableOptions = {}) {
      const id = checkPlaceOwner(owner);
      checkTableName(table, isReservedTable);
      const { account } = dropOptions;
      // Si la tabla sigue en el esquema del espacio, primero pasa al de la conexión: si no, se
      // borraría la fila y la tabla quedaría allá, sin nadie que la quitara.
      if (!isSaved(id)) await ensureConverted(id);
      const { schema } = await placeOf(id);
      const legacyPlace = isSaved(id) ? null : await legacyPlaceOf(id.workspaceId);
      /** El error de la cuenta sigue tal cual: es de quien llama, no del almacén. */
      let accountFailure: { readonly error: unknown } | undefined;
      try {
        // Sin preparar: quitar nunca crea el lugar. Si el esquema ya no existe, no hay nada que
        // quitar (la base lo dice como un aviso, no como un error).
        const dropLocks =
          isSaved(id) || legacyPlace === null
            ? [placeLock(id)]
            : await tableLocks(id, legacyPlace, table);
        await inTransaction(dropLocks, async (client) => {
          // También la copia que haya en el esquema anterior del espacio (una que no se pasó
          // porque su fila nunca cargó, o que dejó después una instancia con el código anterior):
          // si no, quedaría allá sin fila, donde nadie la quita. Va antes del paso de la cuenta,
          // porque mira la fila.
          if (!isSaved(id) && legacyPlace !== null) {
            await dropLegacyCopy(client, dropLocks, id, legacyPlace, table);
          }
          if (isSaved(id)) await claimUnread(client, schema, table);
          await client.query(`drop table if exists ${q(schema)}.${q(table)}`);
          if (account === undefined) return;
          // La fila se va con la tabla, en esta transacción y con el candado de la conexión, el
          // mismo que espera una carga para poner su tabla (ADR 0069). Va después de quitar la
          // tabla, que es donde se espera a quien la lee: la fila no queda tomada mientras tanto.
          try {
            await account(drizzle(client, { schema: accountSchema }));
          } catch (error) {
            accountFailure = { error };
            throw error;
          }
        });
      } catch (error) {
        if (accountFailure !== undefined && error === accountFailure.error) throw error;
        throw toStoreError(error);
      }
    },

    dropReading,
    dropIdleReadings,
    async listReading() {
      const seen = new Map<string, ReadingRef>();
      for (const { ref } of await readingRoles())
        seen.set(`${ref.workspaceId}/${ref.datasetId}`, ref);
      return [...seen.values()];
    },

    async openSession(owner, sessionOptions: OpenSessionOptions = {}): Promise<StoreSession> {
      const { signal } = sessionOptions;
      if (isReading(owner)) return openReading(owner, signal);
      const id = checkPlaceOwner(owner);
      const place = await untilAborted(ready(id), signal, () => {});
      const connect = () => readerPool.acquire(place.role, signal, id.workspaceId);
      let acquired: AcquiredReaderClient;
      try {
        acquired = await connect();
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (!isAuthFailure(error)) throw toStoreError(error);
        // La clave o el rol cambiaron por fuera (otra instancia con otro secreto, una base
        // restaurada en otro servidor, o el lugar se borró): se prepara de nuevo y se intenta una
        // vez más. Si el lugar se borró, preparar lo dice y no crea nada.
        await ready(id, true);
        try {
          acquired = await connect();
        } catch (again) {
          if (signal?.aborted) throw signal.reason;
          throw toStoreError(again);
        }
      }
      const session = createStoreSession(acquired.client, place.schema, acquired.release);
      // Los datasets guardados nacieron con este formato: no hay nada que pasarles antes de leer.
      if (isSaved(id)) return session;
      return {
        async introspect(request, call) {
          await convertBeforeRead(id, call.signal, CATALOG_CONVERT_TIMEOUT_MS);
          return session.introspect(request, call);
        },
        async execute(request, call) {
          await convertBeforeRead(id, call.signal, request.limits.timeoutMs);
          return session.execute(request, call);
        },
        close: () => session.close(),
      };
    },

    async dropConnection(owner) {
      const id = checkOwner(owner);
      // Lo que siga en el esquema del espacio pasa antes al de la conexión, que se borra entero.
      await ensureConverted(id, true);
      const { schema, role } = await placeOf(id);
      const database = await currentDatabase();
      prepared.delete(placeLock(id));
      converted.delete(id.connectionId);
      await readerPool.evictRole(role);
      try {
        await inTransaction([STORE_LOCK, connectionLock(id.connectionId)], async (client) => {
          await client.query(`drop schema if exists ${q(schema)} cascade`);
          if (await hasRole(client, role)) {
            await client.query(`revoke all on database ${q(database)} from ${q(role)}`);
            await client.query(`drop role ${q(role)}`);
          }
          // La marca va con el borrado: una preparación que esperaba este candado la ve y no
          // vuelve a crear el rol ni el esquema.
          await client.query(
            `insert into ${gone} (connection_id) values ($1) on conflict do nothing`,
            [id.connectionId],
          );
        });
      } catch (error) {
        throw toStoreError(error);
      }
      // Una sesión pudo abrir una conexión entre el primer retiro y el borrado del rol: esa
      // tampoco debe quedar guardada, porque el rol con que entró ya no existe.
      await readerPool.evictRole(role);
    },

    legacy,

    async close() {
      closed = true;
      prepared.clear();
      converted.clear();
      await readerPool.close();
    },
  };
  return onLongDeadline(store);
}

/**
 * El almacén con el plazo de lo largo en todo lo que le pide a la base de la app (ADR 0088): espera
 * candados (hasta `lockTimeoutMs`), carga de a mucho y borra esquemas enteros, y no puede caer por
 * el plazo pensado para una consulta corta. Lo pide quien sea: una petición o una tarea. Va también
 * en los métodos de la sesión, que el motor llama después de abrirla: antes de leer, convierten lo
 * que quede del formato anterior. Lo que la sesión lee va por el pool de lectura, con sus plazos.
 *
 * Cada miembro se nombra aquí: uno nuevo del almacén que no se nombre no compila.
 */
function onLongDeadline(store: PostgresMaterializationStore): PostgresMaterializationStore {
  const long = <T>(work: () => Promise<T>): Promise<T> => withQueryDeadline("long", work);
  const { legacy } = store;
  return {
    dialect: store.dialect,
    capabilities: store.capabilities,
    placeOf: (owner) => long(() => store.placeOf(owner)),
    legacyPlaceOf: (workspaceId) => long(() => store.legacyPlaceOf(workspaceId)),
    replaceTable: (request) => long(() => store.replaceTable(request)),
    dropTable: (owner, table, options) => long(() => store.dropTable(owner, table, options)),
    openSession: async (owner, options) => {
      const session = await long(() => store.openSession(owner, options));
      return {
        introspect: (request, call) => long(() => session.introspect(request, call)),
        execute: (request, call) => long(() => session.execute(request, call)),
        close: () => long(() => session.close()),
      };
    },
    dropConnection: (owner) => long(() => store.dropConnection(owner)),
    dropReading: (reading) => long(() => store.dropReading(reading)),
    listReading: () => long(() => store.listReading()),
    dropIdleReadings: () => long(() => store.dropIdleReadings()),
    legacy: {
      workspaces: () => long(() => legacy.workspaces()),
      convert: (workspaceId) => long(() => legacy.convert(workspaceId)),
      retire: (workspaceId) => long(() => legacy.retire(workspaceId)),
    },
    close: () => long(() => store.close()),
  };
}

/**
 * Cómo se escriben las consultas sobre el almacén. Es un Postgres, y declara lo mismo que el
 * conector de Postgres (ADR 0066): los textos repiten la comilla, dos sentencias necesitan su
 * punto y coma, y cada parámetro va con el nombre de su tipo, porque el almacén también recibe
 * los valores como texto. Así un dataset de archivos se comporta igual que uno de una base, también
 * con las fórmulas (ADR 0228).
 */
export const POSTGRES_STORE_DIALECT: SqlDialect = {
  name: "postgresql",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "numbered", prefix: "$" },
  parameterTypes: {
    integer: "bigint",
    decimal: "numeric",
    float: "double precision",
    boolean: "boolean",
    date: "date",
    datetime: "timestamp",
    instant: "timestamptz",
    time: "time",
  },
  rowLimit: "limit",
  // El texto como lo escribe el servidor (el de un `char(n)` con sus espacios) y comparado por
  // sus bytes, tenga la columna la intercalación que tenga (ADR 0226).
  grouping: {
    exactText: `CASE WHEN num_nulls({x}) = 0 THEN format('%s', {x}) COLLATE "C" END`,
  },
  formulas: POSTGRES_FORMULAS,
};

/**
 * Lo que sabe hacer una sesión del almacén. Cancelar suelta la conexión y pide a la base que corte
 * lo que corría (ADR 0069), pero todavía no dice `cancel`: sumarlo cambia lo que la app espera de
 * la sesión, y queda como propuesta del ADR. Tampoco `estimate`.
 */
export const POSTGRES_STORE_CAPABILITIES: readonly Capability[] = [
  "catalog",
  "streaming",
  "read_only_session",
];

/**
 * Arma las inserciones de una carga: junta filas por columna y las manda en una sola sentencia,
 * con un arreglo de textos por columna como parámetro (`unnest`), que la base convierte al tipo
 * de cada columna. Ningún valor va pegado en el texto de la sentencia.
 *
 * Una columna de fechas y horas toma la forma de su primer valor no vacío (instante o sin zona).
 * Mientras no tenga ninguno, se crea sin zona; si el primero llega después y es un instante, la
 * columna se cambia (toda vacía hasta ahí, así que no se pierde nada).
 */
function createLoader(columns: readonly StoreColumn[]) {
  type Form = "instant" | "local" | undefined;
  const forms: Form[] = columns.map(() => undefined);
  const widened = new Set<number>();
  let chunk: (string | null)[][] = columns.map(() => []);
  let rows = 0;
  let bytes = 0;

  const storageOf = (index: number): StorageType => {
    const column = columns[index];
    if (column === undefined) throw new Error("Column out of range");
    if (column.type !== "datetime") return STORAGE[column.type];
    return forms[index] === "instant" ? INSTANT : LOCAL_DATETIME;
  };

  return {
    /** Suma una fila. `created` dice si la tabla ya existe con las formas que había. */
    add(row: readonly CommonValue[], created: boolean): void {
      if (!Array.isArray(row) || row.length !== columns.length) {
        throw new AppError("internal", "A row to load does not have one value per column", {
          details: { reason: "invalid_rows" },
        });
      }
      columns.forEach((column, index) => {
        const text = storageText(column.type, index, row[index]);
        if (column.type === "datetime" && text !== null) {
          const form = isInstant(text) ? "instant" : "local";
          const known = forms[index];
          if (known === undefined) {
            forms[index] = form;
            if (created && form === "instant") widened.add(index);
          } else if (known !== form) {
            throw doesNotFit(index, "mixes instants (ending in Z) with local date-times");
          }
        }
        chunk[index]?.push(text);
        bytes += text === null ? 1 : text.length + 1;
      });
      rows += 1;
    },
    full(): boolean {
      return rows >= CHUNK_ROWS || bytes >= CHUNK_BYTES;
    },
    /** Las columnas de la tabla, para crearla. */
    definition(): string {
      return columns
        .map((column, index) => `${q(column.name)} ${storageOf(index).sourceType}`)
        .join(", ");
    },
    /** Lo juntado hasta ahora, listo para insertar, y lo vacía. */
    take(): {
      sql: string;
      values: (string | null)[][] | undefined;
      widened: number[];
    } {
      const names = columns.map((column) => q(column.name)).join(", ");
      const arrays = columns.map((_, index) => `$${index + 1}::text[]`).join(", ");
      const aliases = columns.map((_, index) => `c${index}`).join(", ");
      const casts = columns.map((_, index) => storageOf(index).cast(`u.c${index}`)).join(", ");
      const sql = `(${names}) select ${casts} from unnest(${arrays}) as u(${aliases})`;
      const values = rows > 0 ? chunk : undefined;
      const changed = [...widened];
      widened.clear();
      chunk = columns.map(() => []);
      rows = 0;
      bytes = 0;
      return { sql, values, widened: changed };
    },
    stored(): StoredColumn[] {
      return columns.map((column, index) => ({
        name: column.name,
        type: column.type,
        sourceType: storageOf(index).sourceType,
      }));
    },
  };
}
