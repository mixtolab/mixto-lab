/**
 * Caché de resultados del motor de consultas (tarea 10 de F1, ADR 0041), del lado de la app: qué
 * política rige, la llave de cada resultado, y cómo se invalida. Guardar, comprimir, mandar lo
 * grande al almacén de archivos y la espera compartida entre instancias son de
 * `@mixto/platform` (`createResultCache`); aquí se decide qué se guarda y bajo qué llave.
 *
 * Las reglas del contrato de acceso a datos (ADR 0032) que esta llave cumple:
 * 1. La llave lleva la huella entera de la consulta (`queryFingerprint`: valores, variables de
 *    contexto usadas y la decisión de acceso de quien pide) más el dataset y su versión. Suma la
 *    conexión (un dataset se mueve sin cambiar de versión), el estado de la conexión, los
 *    límites que pidió quien consulta y la generación de invalidación. No quita nada ni arma
 *    por su cuenta la parte del acceso: la toma de la huella.
 * 2. Se guarda lo que devuelve `executeQuery` con esa misma decisión, ya filtrado. Nunca filas
 *    crudas para filtrar después.
 * 3. La decisión de acceso se toma en cada pedido, antes de buscar aquí; y el SQL libre (una
 *    consulta suelta o un borrador) no entra a la caché: corre como antes, tras
 *    `assertFullConnectionAccess`. Un cambio de política o de valores cambia la llave en el
 *    pedido siguiente: no hace falta invalidar para estar correcto.
 */
import { createHash, randomUUID } from "node:crypto";
import { type ColumnInfo, isCommonType, type Row } from "@mixto/connectors";
import {
  AppError,
  type CachePolicy,
  cachePolicyFromColumns,
  installationCachePolicy,
  resolveCachePolicy,
} from "@mixto/core";
import { connection, type DatabaseExecutor, dataset, materialization, workspace } from "@mixto/db";
import {
  CACHE_OPERATION_MS,
  type Cache,
  createDeadlineCache,
  type JsonValue,
  type ResultCache,
} from "@mixto/platform";
import {
  cacheExpiresAt,
  type QueryLimits,
  type QueryResult,
  type QueryStats,
  type TruncatedBy,
} from "@mixto/query";
import { and, eq } from "drizzle-orm";

/**
 * El formato de la llave y de lo guardado. Subirlo deja lo anterior sin uso.
 *
 * La 2 (ADR 0066): la marca de un parámetro va con el nombre de su tipo en las fuentes que lo
 * declaran, así que la misma consulta con los mismos valores puede dar otro resultado que con el
 * motor anterior (`{{a}} < {{b}}` comparaba 9 y 10 como textos). Lo guardado antes no se sirve.
 */
const KEY_VERSION = 2;

/** Lo que el motor de consultas necesita para usar la caché. Sin esto, no hay caché (como antes). */
export interface QueryCacheDeps {
  results: ResultCache;
  /** La caché de la instalación: de ella salen las generaciones de invalidación. */
  cache: Cache;
  /** La política por defecto de la instalación (`QUERY_CACHE_DEFAULT_SECONDS`). */
  installation: CachePolicy;
  /** Lo más que vive un resultado guardado (`QUERY_CACHE_MAX_AGE_HOURS`). */
  maxAgeMs: number;
  /** El reloj con que se armó `results`: de él sale la edad de lo que se entrega. */
  now: () => Date;
}

export function installationPolicyOf(defaultSeconds: number): CachePolicy {
  return installationCachePolicy(defaultSeconds);
}

// ── Qué política rige, y lo que de la conexión entra en la llave ──────────────────────────────

export interface CacheContext {
  policy: CachePolicy;
  source: "dataset" | "connection" | "installation";
  /** La zona horaria del espacio: de ella depende "hasta una hora del día". */
  timezone: string;
  /** Qué estado de la conexión produjo el resultado (ver `connectionStamp`). */
  connectionStamp: string;
  /**
   * Cuánto después de vencido se entrega lo guardado, en milisegundos ("servir y refrescar", ADR
   * 0111). Cero: nunca se entrega lo vencido. Solo con una política que vence por tiempo: una
   * `manual` no vence, y el tope de vida de la instalación manda siempre.
   */
  staleMs: number;
}

/**
 * Una huella de lo que identifica a qué fuente le habla una conexión y con qué credencial: el
 * conector, la versión de sus datos guardados, los datos que no son secretos (servidor, base,
 * usuario) y los secretos tal como están sellados en la base. Cambiar a dónde apunta una conexión
 * o su credencial cambia la llave: nadie recibe lo que respondió otra fuente u otra cuenta (en una
 * bodega o una API, la credencial decide qué se ve). No incluye el nombre ni la fecha de la
 * última prueba, que no cambian qué se lee.
 *
 * Los secretos no se abren: entra la huella de su texto sellado, que da la bóveda
 * (`sealedSecretsStamp` en `connection-vault.ts`, el único módulo que toca esa tabla) y cambia
 * cada vez que se escribe (el sellado lleva un número al azar). Por eso volver a escribir la
 * misma contraseña, o rotar la llave maestra, también cambia la llave: lo guardado se vuelve a
 * calcular una vez, que es el lado seguro (revisión de la tarea 10).
 */
export function connectionStamp(row: {
  connectorId: string;
  settingsVersion: number;
  config: unknown;
  /** La huella de los secretos sellados de la conexión; `null` si no tiene ninguno. */
  secrets: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([row.connectorId, row.settingsVersion, stable(row.config), row.secrets]),
      "utf8",
    )
    .digest("hex");
}

/** El JSON con las claves de cada objeto en orden, para que el mismo dato dé siempre lo mismo. */
export function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, stable(inner)]),
    );
  }
  return value;
}

/**
 * La política que rige un dataset y lo que entra en su llave desde la conexión. `secretsStamp`
 * da la huella de los secretos de la conexión (la bóveda, que es quien puede leerlos); se pide
 * solo si la política guarda algo.
 */
export async function cacheContextOf(
  db: DatabaseExecutor,
  installation: CachePolicy,
  target: { workspaceId: string; datasetId: string },
  secretsStamp: () => Promise<string | null>,
): Promise<CacheContext | null> {
  const [row] = await db
    .select({
      datasetPolicy: dataset.cachePolicy,
      datasetSeconds: dataset.cacheSeconds,
      datasetDailyAt: dataset.cacheDailyAt,
      datasetStaleSeconds: dataset.cacheStaleSeconds,
      connectionPolicy: connection.cachePolicy,
      connectionSeconds: connection.cacheSeconds,
      connectionDailyAt: connection.cacheDailyAt,
      connectorId: connection.connectorId,
      settingsVersion: connection.settingsVersion,
      config: connection.config,
      timezone: workspace.timezone,
    })
    .from(dataset)
    .innerJoin(connection, eq(connection.id, dataset.connectionId))
    .innerJoin(workspace, eq(workspace.id, dataset.workspaceId))
    .where(and(eq(dataset.id, target.datasetId), eq(dataset.workspaceId, target.workspaceId)));
  if (!row) return null;
  const { policy, source } = resolveCachePolicy({
    dataset: cachePolicyFromColumns({
      cachePolicy: row.datasetPolicy,
      cacheSeconds: row.datasetSeconds,
      cacheDailyAt: row.datasetDailyAt,
    }),
    connection: cachePolicyFromColumns({
      cachePolicy: row.connectionPolicy,
      cacheSeconds: row.connectionSeconds,
      cacheDailyAt: row.connectionDailyAt,
    }),
    installation,
  });
  const secrets = policy.kind === "none" ? null : await secretsStamp();
  return {
    policy,
    source,
    timezone: row.timezone,
    connectionStamp: connectionStamp({ ...row, secrets }),
    staleMs:
      (policy.kind === "duration" || policy.kind === "daily_at") && row.datasetStaleSeconds !== null
        ? row.datasetStaleSeconds * 1000
        : 0,
  };
}

/**
 * Qué tiene cargado una conexión de archivos en el almacén de materialización (ADR 0033): una
 * huella de la fila de cada una de sus tablas (cuál es, en qué estado va su última carga y cuándo
 * terminó). Una consulta sobre el almacén ve solo las tablas de su conexión (ADR 0064): recargar,
 * agregar o quitar una cambia lo que pueden entregar las consultas de esa conexión, así que cambia
 * la llave de esas y de ninguna otra. Sale de la base y no de un aviso: no depende de que nadie
 * recuerde invalidar, ni de que la caché esté arriba.
 *
 * La carga cambia la fila al empezar (`load_id`, nuevo en cada carga) y al terminar
 * (`refreshed_at`), y la tabla del almacén cambia entre las dos. **Mientras alguna fila de la
 * conexión está en `loading` no hay huella (`null`) y la caché no se usa**: lo que se calcula en
 * medio puede ser la tabla vieja o la nueva, y si la carga no llega a marcarse lista (falla o muere
 * entre cambiar la tabla y anotarlo) la fila no vuelve a cambiar sola, así que una llave armada en
 * ese estado seguiría entregando la tabla vieja (revisión de la integración, ADR 0041). La carga
 * de otra conexión no la toca: sus tablas no las lee esta.
 *
 * Quitar una tabla borra su fila, así que la huella puede volver a un valor que ya tuvo. Por eso
 * quien calcula vuelve a leerla al terminar y solo guarda si no cambió (`keep` en
 * `query-run-cache.ts`): lo que vio otra cosa que lo de su huella no queda bajo ella.
 *
 * Antes del ADR 0064 la huella juntaba las filas de todo el espacio. No hace falta cambiar la
 * versión de las llaves: una llave de entonces solo coincide con una de ahora si todas las filas
 * del espacio eran de esta conexión (o no había ninguna), y en ese caso la consulta veía las
 * mismas tablas que ve hoy.
 */
export async function storeStamp(
  db: DatabaseExecutor,
  target: { workspaceId: string; connectionId: string },
): Promise<string | null> {
  const rows = await db
    .select({
      id: materialization.id,
      connectionId: materialization.connectionId,
      tableName: materialization.tableName,
      status: materialization.status,
      loadId: materialization.loadId,
      refreshedAt: materialization.refreshedAt,
      rowCount: materialization.rowCount,
      sourceFingerprint: materialization.sourceFingerprint,
    })
    .from(materialization)
    .where(
      and(
        eq(materialization.workspaceId, target.workspaceId),
        eq(materialization.connectionId, target.connectionId),
      ),
    )
    .orderBy(materialization.id);
  if (rows.some((row) => row.status === "loading")) return null;
  return createHash("sha256")
    .update(
      JSON.stringify(
        rows.map((row) => [
          row.id,
          row.connectionId,
          row.tableName,
          row.status,
          row.loadId,
          row.refreshedAt?.toISOString() ?? null,
          row.rowCount,
          row.sourceFingerprint,
        ]),
      ),
      "utf8",
    )
    .digest("hex");
}

// ── Invalidación ───────────────────────────────────────────────────────────────────────────────

/** Hasta dónde se invalida: todo el espacio, una conexión o un dataset. */
export type InvalidationScope =
  | { kind: "all" }
  | { kind: "connection"; connectionId: string }
  | { kind: "dataset"; datasetId: string };

/**
 * La caché no sabe borrar por prefijo, así que invalidar es cambiar la "generación" de un alcance:
 * un valor al azar que va dentro de la llave de cada resultado. Lo guardado con la generación
 * anterior queda sin llave que lo encuentre y se va solo, por su vencimiento. Una consulta que
 * ya había partido cuando se invalidó guarda su resultado con la generación vieja: nadie lo ve.
 *
 * **Una generación que falta nunca vale lo que valía antes.** Puede faltar porque nunca se creó,
 * porque venció o porque la caché la expulsó (Redis con poca memoria; ADR 0097). Si faltar fuera
 * un valor fijo (antes, "0"), el resultado guardado con ese valor antes de invalidar volvería a
 * tener llave y se entregaría lo invalidado. Por eso al leerla, si falta, se crea una nueva al
 * azar (`readEpochs`).
 */
export function epochName(workspaceId: string, scope: InvalidationScope): string {
  switch (scope.kind) {
    case "all":
      return `qepoch/${workspaceId}/all`;
    case "connection":
      return `qepoch/${workspaceId}/c/${scope.connectionId}`;
    case "dataset":
      return `qepoch/${workspaceId}/d/${scope.datasetId}`;
  }
}

/**
 * Cuánto vive una generación creada al leerla: más que lo que puede vivir un resultado (el mayor
 * `QUERY_CACHE_MAX_AGE_HOURS` que acepta la configuración, 8760 horas, más una de margen). Nada
 * depende de esto: si venciera antes, la siguiente lectura crea otra y lo guardado con la
 * anterior se vuelve a calcular, que es lo mismo que una invalidación.
 */
const NEW_EPOCH_TTL_MS = (8760 + 1) * 3_600_000;

/** Cuántas veces se intenta acordar una generación con las demás instancias antes de rendirse. */
const EPOCH_ATTEMPTS = 3;

export interface Epochs {
  all: string;
  connection: string;
  dataset: string;
}

/**
 * Lee la generación de un alcance. Si falta la crea, con un valor al azar y `setIfAbsent`: si dos
 * instancias lo hacen a la vez, una sola gana y las dos usan la misma. Sirve igual con cualquier
 * caché (memoria, Postgres, Redis), sin código propio de ninguna.
 */
async function readEpoch(cache: Cache, name: string): Promise<string> {
  for (let attempt = 0; attempt < EPOCH_ATTEMPTS; attempt += 1) {
    const found = await cache.get(name);
    if (typeof found === "string") return found;
    if (found !== undefined) break;
    const created = randomUUID();
    if (await cache.setIfAbsent(name, created, { ttlMs: NEW_EPOCH_TTL_MS })) return created;
    // Otra instancia la creó entre medio: se lee la suya.
  }
  // Sin una generación firme no se puede armar la llave: quien llama sigue sin caché.
  throw new AppError("internal", "The cache generation could not be read", {
    details: { reason: "cache_epoch_unreadable" },
  });
}

/**
 * Las generaciones se leen directo de la caché, antes de llegar a `serve`: con plazo por
 * operación (ADR 0083, "Cambios de la revisión"). Si la caché no responde, falla al cumplirse el
 * plazo, y quien llama sigue sin caché, igual que con cualquier otro fallo. Una que falta se crea
 * al leerla (ver `epochName`).
 */
export async function readEpochs(
  cache: Cache,
  target: { workspaceId: string; connectionId: string; datasetId: string },
  operationMs: number = CACHE_OPERATION_MS,
): Promise<Epochs> {
  const timed = createDeadlineCache(cache, operationMs);
  const [all, conn, ds] = await Promise.all([
    readEpoch(timed, epochName(target.workspaceId, { kind: "all" })),
    readEpoch(
      timed,
      epochName(target.workspaceId, { kind: "connection", connectionId: target.connectionId }),
    ),
    readEpoch(
      timed,
      epochName(target.workspaceId, { kind: "dataset", datasetId: target.datasetId }),
    ),
  ]);
  return { all, connection: conn, dataset: ds };
}

/**
 * Invalida lo guardado de un alcance: a partir de aquí ninguna petición lo encuentra. Quien
 * llama es quien decide si la persona puede hacerlo y lo anota en la auditoría (tarea 19).
 */
export async function invalidateQueryCache(
  deps: Pick<QueryCacheDeps, "cache" | "maxAgeMs">,
  workspaceId: string,
  scope: InvalidationScope,
  operationMs: number = CACHE_OPERATION_MS,
): Promise<void> {
  // La generación vive lo que vive lo más viejo que pudiera haber guardado, más un margen. Si falta
  // antes (expulsada) o después (vencida), la lectura siguiente crea otra: nada se revive.
  // Con plazo: si la caché no responde, invalidar falla en vez de quedarse esperando. Si la
  // escritura llega después igual, lo guardado queda invalidado entonces: nunca revive nada.
  await createDeadlineCache(deps.cache, operationMs).set(
    epochName(workspaceId, scope),
    randomUUID(),
    { ttlMs: deps.maxAgeMs + 3_600_000 },
  );
}

// ── La llave ───────────────────────────────────────────────────────────────────────────────────

export interface CacheKeyParts {
  workspaceId: string;
  connectionId: string;
  connectionStamp: string;
  datasetId: string;
  /** El número de la versión publicada que corre. */
  version: number;
  /**
   * La huella de la consulta (`queryFingerprint`): valores, contexto usado y decisión de acceso.
   * Entra entera.
   */
  fingerprint: string;
  /** Los límites con que corre: un resultado cortado a menos filas no le sirve a quien pide más. */
  limits: QueryLimits;
  epochs: Epochs;
  /**
   * Solo si la conexión corre sobre el almacén de materialización (archivos): qué hay cargado en
   * el espacio (`storeStamp`). `null` en las demás.
   */
  store: string | null;
}

/** SHA-256 de todo lo que hace distinto a un resultado. Dos pedidos comparten si, y solo si, es igual. */
export function queryCacheDigest(parts: CacheKeyParts): string {
  const { limits } = parts;
  return createHash("sha256")
    .update(
      JSON.stringify({
        v: KEY_VERSION,
        workspace: parts.workspaceId,
        connection: parts.connectionId,
        connectionStamp: parts.connectionStamp,
        dataset: parts.datasetId,
        version: parts.version,
        fingerprint: parts.fingerprint,
        limits: [limits.maxRows, limits.timeoutMs, limits.maxResultBytes, limits.maxBytesRead],
        epochs: [parts.epochs.all, parts.epochs.connection, parts.epochs.dataset],
        store: parts.store,
      }),
      "utf8",
    )
    .digest("hex");
}

// ── Lo que se guarda ───────────────────────────────────────────────────────────────────────────

/** Un `QueryResult` como se guarda: JSON llano. Lleva sus columnas, con `masked` (ADR 0038). */
export type StoredQueryResult = {
  columns: { name: string; type: string; masked?: true }[];
  rows: JsonValue[][];
  truncated: boolean;
  truncatedBy: TruncatedBy | null;
  stats: {
    rows: number;
    resultBytes: number;
    bytesRead: number | null;
    estimatedBytesRead: number | null;
    durationMs: number;
  };
};

export function toStored(result: QueryResult): StoredQueryResult {
  return {
    columns: result.columns.map((column) => ({
      name: column.name,
      type: column.type,
      ...(column.masked === true ? { masked: true as const } : {}),
    })),
    rows: result.rows.map((row) => [...row]),
    truncated: result.truncated,
    truncatedBy: result.truncatedBy,
    stats: { ...result.stats },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Lo guardado de vuelta a un resultado, o `null` si no tiene la forma (se vuelve a calcular). */
export function fromStored(value: unknown): QueryResult | null {
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return null;
  if (typeof value.truncated !== "boolean" || !isRecord(value.stats)) return null;
  const truncatedBy = value.truncatedBy;
  if (truncatedBy !== null && truncatedBy !== "rows" && truncatedBy !== "result_size") return null;
  const columns: (ColumnInfo & { masked?: true })[] = [];
  for (const column of value.columns) {
    if (!isRecord(column) || typeof column.name !== "string" || !isCommonType(column.type)) {
      return null;
    }
    columns.push({
      name: column.name,
      type: column.type,
      ...(column.masked === true ? { masked: true as const } : {}),
    });
  }
  const width = columns.length;
  const rows: Row[] = [];
  for (const row of value.rows) {
    if (!Array.isArray(row) || row.length !== width) return null;
    rows.push(row as Row);
  }
  const stats = value.stats;
  const count = (key: string): number | null => {
    const n = stats[key];
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  };
  const optional = (key: string): number | null | undefined => {
    const n = stats[key];
    if (n === null) return null;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
  };
  const [statRows, resultBytes, durationMs] = [
    count("rows"),
    count("resultBytes"),
    count("durationMs"),
  ];
  const [bytesRead, estimated] = [optional("bytesRead"), optional("estimatedBytesRead")];
  if (
    statRows === null ||
    resultBytes === null ||
    durationMs === null ||
    bytesRead === undefined ||
    estimated === undefined
  ) {
    return null;
  }
  const out: QueryStats = {
    rows: statRows,
    resultBytes,
    bytesRead,
    estimatedBytesRead: estimated,
    durationMs,
  };
  return { columns, rows, truncated: value.truncated, truncatedBy, stats: out };
}

/** Cuándo vence lo guardado en `storedAt` con esta política y esta zona. */
export function expiryOf(context: CacheContext): (storedAt: Date) => Date | null {
  return (storedAt) => cacheExpiresAt(context.policy, storedAt, context.timezone);
}
