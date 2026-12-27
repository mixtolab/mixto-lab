/**
 * El paso 5 del motor (ADR 0031): buscar en la caché, y si no hay, que una sola instancia vaya a
 * la fuente. Es el único lugar donde `runQuery` toca la caché de resultados; la llave y la
 * política están en `query-cache.ts` y el almacenamiento y la espera, en `@mixto/platform`.
 *
 * Nada de aquí le quita un permiso a nadie: se llega con la decisión de acceso ya tomada (la
 * huella la trae) y con `query.edit` ya comprobado. Cada petición, también la que se queda con lo
 * que dejó otra, anota su propia ejecución en el historial y revisa el esquema (ADR 0038).
 */
import { type Actor, AppError, type Logger } from "@mixto/core";
import type { Database, QueryOrigin } from "@mixto/db";
import { cancelledError, type QueryLimits, type QueryResult } from "@mixto/query";
import {
  cacheContextOf,
  expiryOf,
  fromStored,
  type QueryCacheDeps,
  queryCacheDigest,
  readEpochs,
  type StoredQueryResult,
  toStored,
} from "./query-cache";
import { QueryRefreshSkipped } from "./query-refresh-skipped";

/**
 * Quien refresca lo vencido ("servir y refrescar", ADR 0111). Sin esto no se entrega lo vencido:
 * nadie lo refrescaría, y servirlo sin refrescarlo sería servir datos viejos hasta su tope.
 */
export interface RefreshQueue {
  /**
   * Pide que se vuelva a calcular una llave cuyo resultado se entregó vencido, a nombre de quien lo
   * recibió y con los mismos valores y límites. Nunca lanza: lo que salga mal es `unavailable`.
   */
  submit(input: RefreshInput): Promise<RefreshState>;
  /**
   * Si lo que refresca una fuente que lanza trabajos (`async_jobs`) llega a guardarse: solo en modo
   * servidor, donde la cola espera en el mismo proceso. En serverless la cola mira la caché en la
   * llamada que lanza el trabajo y nunca guarda (ADR 0041, "Integración con las tareas 11 y 17"):
   * ahí el refresco cobraría en la fuente sin refrescar nada, y lo vencido no se entrega.
   */
  asyncSourcesStore: boolean;
}

export interface RefreshInput {
  actor: Actor;
  workspaceId: string;
  datasetId: string;
  /** La llave de la caché (su resumen) a refrescar. Identifica al refresco: uno por llave. */
  key: string;
  /** Los valores que se pidieron, sin revisar, tal como llegaron. */
  params: unknown;
  /** Los límites con que corrió quien recibió lo vencido: son los de la llave. */
  limits: QueryLimits;
  origin: QueryOrigin;
  /**
   * La página publicada por la que recibió lo vencido quien solo ve (ADR 0183): el refresco se
   * autoriza por ella, como su lectura. Sin ella, el refresco pide `query.edit`.
   */
  page?: { pageId: string } | undefined;
}

/**
 * Qué pasó con el refresco al entregar lo vencido: lo lanzó esta petición (`started`), ya había
 * uno en cola o corriendo (`pending`), o no se pudo (`unavailable`: la cola no lo aceptó, o terminó
 * otro hace menos de un minuto).
 */
export type RefreshState = "started" | "pending" | "unavailable";

export interface CachePlan {
  deps: QueryCacheDeps;
  key: { workspaceId: string; digest: string };
  expiresOf: (storedAt: Date) => Date | null;
  /**
   * Cuánto después de vencido se entrega lo guardado, y lo que más vive en la caché lo que se
   * guarde (ADR 0111). Cero: lo vencido no se entrega ni se guarda más tiempo.
   */
  staleMs: number;
  logger: Logger;
  /**
   * Si lo recién calculado se puede guardar bajo esta llave. Solo en las conexiones de archivos:
   * lo cargado en el espacio no cambió mientras se calculaba (la huella del almacén es la misma
   * que entró en la llave). `null`: siempre se puede.
   */
  keep: (() => Promise<boolean>) | null;
}

/**
 * Decide si esta ejecución pasa por la caché y con qué llave. `null`: no pasa (sin caché
 * configurada, o la política que rige es "sin caché"), y corre como antes de la tarea 10.
 */
export async function planCache(
  deps: {
    db: Database;
    logger: Logger;
    queryCache?: QueryCacheDeps | undefined;
    refresh?: RefreshQueue | undefined;
  },
  workspaceId: string,
  run: {
    connectionId: string;
    datasetId: string;
    version: number;
    /** La huella de la consulta, con la decisión de acceso de quien pide adentro. */
    fingerprint: string;
    limits: QueryLimits;
    /**
     * La huella de los secretos de la conexión (la da la bóveda, `sealedSecretsStamp`): otra
     * credencial, otra llave. Se pide solo si la política guarda algo.
     */
    secretsStamp: () => Promise<string | null>;
    /**
     * Solo para una conexión que corre sobre el almacén de materialización (archivos): qué tiene
     * cargado esa conexión. Otro dato cargado, otra llave. Si da `null` (hay una carga en curso en
     * la conexión), no se usa la caché. `null` en las demás conexiones.
     */
    storeStamp: (() => Promise<string | null>) | null;
    /**
     * Si lo vencido se puede entregar con esta fuente: la que lanza trabajos y corre en serverless
     * no (ver `RefreshQueue.asyncSourcesStore`).
     */
    staleAllowed: boolean;
  },
): Promise<CachePlan | null> {
  const cache = deps.queryCache;
  if (cache === undefined) return null;
  const context = await cacheContextOf(
    deps.db,
    cache.installation,
    { workspaceId, datasetId: run.datasetId },
    run.secretsStamp,
  );
  if (context === null || context.policy.kind === "none") return null;
  let epochs: Awaited<ReturnType<typeof readEpochs>>;
  try {
    epochs = await readEpochs(cache.cache, {
      workspaceId,
      connectionId: run.connectionId,
      datasetId: run.datasetId,
    });
  } catch (error) {
    // Sin saber la generación no se puede armar la llave: la caché no se usa, la consulta sí.
    deps.logger.warn("query.cache.unavailable", { error });
    return null;
  }
  let store: string | null = null;
  let keep: CachePlan["keep"] = null;
  const readStore = run.storeStamp;
  if (readStore !== null) {
    try {
      store = await readStore();
    } catch (error) {
      // Sin saber qué hay cargado no se puede armar la llave: la caché no se usa, la consulta sí.
      deps.logger.warn("query.cache.unavailable", { error });
      return null;
    }
    // Una carga en curso en la conexión: lo que se calcule puede ser la tabla vieja o la nueva, y
    // no hay huella que lo separe. Ni se lee ni se guarda hasta que la fila cambie.
    if (store === null) return null;
    // La huella se lee antes que los datos. Si entre las dos lecturas se carga o se quita una
    // tabla, lo calculado no es de esta huella; y quitar una tabla puede volver a armarla (la
    // fila desaparece). Así que se guarda solo si la huella sigue igual al terminar.
    const before = store;
    keep = async () => {
      try {
        return (await readStore()) === before;
      } catch (error) {
        deps.logger.warn("query.cache.unavailable", { error });
        return false;
      }
    };
  }
  const digest = queryCacheDigest({
    workspaceId,
    connectionId: run.connectionId,
    connectionStamp: context.connectionStamp,
    datasetId: run.datasetId,
    version: run.version,
    fingerprint: run.fingerprint,
    limits: run.limits,
    epochs,
    store,
  });
  return {
    deps: cache,
    key: { workspaceId, digest },
    expiresOf: expiryOf(context),
    // Sin quien refresque, o con una fuente cuyo refresco no guardaría, lo vencido no se entrega.
    staleMs: deps.refresh !== undefined && run.staleAllowed ? context.staleMs : 0,
    logger: deps.logger,
    keep,
  };
}

export interface ServedQuery {
  result: QueryResult;
  /** Si salió de la caché: su edad y hasta cuándo vale. `null` si lo calculó esta petición. */
  cached: { ageSeconds: number; expiresAt: Date | null } | null;
  /** Lo que salió de la caché ya había vencido (`expiresAt` está en el pasado): ADR 0111. */
  stale: boolean;
}

/** El tiempo de la consulta se acabó esperando a otra que calculaba lo mismo. */
function waitTimeout(limits: QueryLimits): AppError {
  return new AppError("source_error", "The query did not finish within the time limit", {
    details: { errorClass: "timeout", limit: "time", max: limits.timeoutMs },
  });
}

/**
 * Entrega el resultado de la caché si está vigente. Si no, esta petición o la que ganó el
 * reclamo (puede ser de otra instancia) va a la fuente con `fromSource`, y el resto espera.
 */
export async function serveFromCache(
  plan: CachePlan,
  fromSource: () => Promise<QueryResult>,
  options: {
    limits: QueryLimits;
    signal: AbortSignal | undefined;
    /** `false`: no entregar lo vencido aunque el dataset lo pida (el precalentado, ADR 0043). */
    deliverStale?: boolean;
  },
): Promise<ServedQuery> {
  let computed: QueryResult | undefined;
  const served = await plan.deps.results.serve<StoredQueryResult>({
    ...plan.key,
    expiresOf: plan.expiresOf,
    waitMs: options.limits.timeoutMs,
    signal: options.signal,
    // Entregar lo vencido es de quien lo pidió; guardar para quien sí lo entrega, de todos.
    ...(plan.staleMs > 0 && options.deliverStale !== false ? { staleMs: plan.staleMs } : {}),
    ...(plan.staleMs > 0 ? { keepStaleMs: plan.staleMs } : {}),
    onAbort: () => cancelledError(),
    onTimeout: () => waitTimeout(options.limits),
    compute: async () => {
      computed = await fromSource();
      return toStored(computed);
    },
    ...(plan.keep === null ? {} : { keep: plan.keep }),
  });
  if (computed !== undefined) return { result: computed, cached: null, stale: false };
  const result = fromStored(served.value);
  if (result === null) {
    // Lo guardado no tiene la forma esperada (otra versión de la app lo escribió): se ignora.
    plan.logger.warn("query.cache.unreadable", { digest: plan.key.digest });
    return { result: await fromSource(), cached: null, stale: false };
  }
  const age = Math.floor((plan.deps.now().getTime() - served.storedAt.getTime()) / 1000);
  return {
    result,
    cached: { ageSeconds: Math.max(0, age), expiresAt: served.expiresAt },
    stale: served.origin === "stale",
  };
}

/**
 * El refresco de lo vencido, ya dentro de la cola (ADR 0111): recalcula la llave del plan si nadie
 * más lo hace y no hay algo vigente, y lo guarda (con la regla de fechado de siempre). No espera a
 * nadie: si otro calcula esta llave, o ya hay algo vigente, no calcula y lo dice. Quien lo corre ya
 * tiene su lugar en la conexión, así que esperar a otro con un lugar tomado podría trabarlo.
 */
export async function refreshInCache(
  plan: CachePlan,
  fromSource: () => Promise<QueryResult>,
): Promise<QueryResult> {
  let computed: QueryResult | undefined;
  const outcome = await plan.deps.results.refresh({
    ...plan.key,
    expiresOf: plan.expiresOf,
    ...(plan.staleMs > 0 ? { keepStaleMs: plan.staleMs } : {}),
    compute: async () => {
      computed = await fromSource();
      return toStored(computed);
    },
    ...(plan.keep === null ? {} : { keep: plan.keep }),
  });
  if (outcome.kind !== "computed" || computed === undefined) {
    throw new QueryRefreshSkipped(outcome.kind === "computed" ? "fresh" : outcome.kind);
  }
  return computed;
}

/**
 * Lo que dejó antes otra ejecución con esta misma llave, si sigue vigente. No espera a nadie ni
 * reclama la llave: es lo que usa la cola de consultas largas (ADR 0041, "Integración con las
 * tareas 11 y 17"). Vigente es lo mismo que para `serveFromCache`: la política de hoy y el tope de
 * vida de la instalación.
 */
export async function peekCache(plan: CachePlan): Promise<
  | (Omit<ServedQuery, "cached"> & {
      cached: NonNullable<ServedQuery["cached"]>;
    })
  | null
> {
  const stored = await plan.deps.results.read<StoredQueryResult>(plan.key);
  if (stored === undefined) return null;
  const now = plan.deps.now().getTime();
  const expires = plan.expiresOf(stored.storedAt);
  if (expires !== null && expires.getTime() <= now) return null;
  if (now - stored.storedAt.getTime() >= plan.deps.maxAgeMs) return null;
  const result = fromStored(stored.value);
  if (result === null) {
    plan.logger.warn("query.cache.unreadable", { digest: plan.key.digest });
    return null;
  }
  const age = Math.floor((now - stored.storedAt.getTime()) / 1000);
  return { result, cached: { ageSeconds: Math.max(0, age), expiresAt: expires }, stale: false };
}

/**
 * Guarda un resultado que esta ejecución calculó, bajo la llave del plan. `startedAt` es cuándo
 * empezó a calcularlo (con el reloj de la caché, `plan.deps.now`): lo guardado vale desde ahí.
 * Si lo cargado en el espacio cambió mientras se calculaba (`plan.keep`), no se guarda.
 */
export async function storeInCache(
  plan: CachePlan,
  result: QueryResult,
  startedAt: Date,
): Promise<void> {
  if (plan.keep !== null && !(await plan.keep())) return;
  await plan.deps.results.put(
    {
      ...plan.key,
      expiresOf: plan.expiresOf,
      startedAt,
      ...(plan.staleMs > 0 ? { keepStaleMs: plan.staleMs } : {}),
    },
    toStored(result),
  );
}
