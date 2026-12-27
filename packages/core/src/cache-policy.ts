/**
 * Política de caché de los resultados (tarea 10 de F1, ADR 0041). Qué tan viejo puede ser un
 * resultado guardado para que se entregue en vez de volver a preguntarle a la fuente.
 *
 * Cuatro políticas:
 * - `none`: sin caché. Siempre se consulta la fuente.
 * - `duration`: vale N segundos desde que se guardó.
 * - `daily_at`: vale hasta la próxima vez que el reloj del espacio marca esa hora (`HH:MM`), en
 *   la zona horaria del espacio. Sirve a las fuentes que se cargan una vez al día.
 * - `manual`: vale hasta que alguien la invalide (con un tope de vida de la instalación).
 *
 * Se elige por dataset, con un valor por defecto por conexión y otro por instalación. Este
 * archivo solo define la forma y las reglas de elegir; calcular cuándo vence va en `@mixto/query`
 * porque necesita la zona horaria. Se guarda en columnas llanas (`cache_policy`, `cache_seconds`,
 * `cache_daily_at`), no como un documento.
 */
import { AppError } from "./errors";

export const CACHE_POLICY_KINDS = ["none", "duration", "daily_at", "manual"] as const;
export type CachePolicyKind = (typeof CACHE_POLICY_KINDS)[number];

export type CachePolicy =
  | { readonly kind: "none" }
  | { readonly kind: "duration"; readonly seconds: number }
  | { readonly kind: "daily_at"; readonly time: string }
  | { readonly kind: "manual" };

/** Una duración va de un segundo a un año. Más que eso es `manual`. */
export const CACHE_DURATION_MIN_SECONDS = 1;
export const CACHE_DURATION_MAX_SECONDS = 365 * 24 * 60 * 60;

/** La hora del día: `HH:MM`, de 00:00 a 23:59. */
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isCacheTime(value: unknown): value is string {
  return typeof value === "string" && TIME.test(value);
}

/** Minutos desde la medianoche de una hora `HH:MM`. */
export function cacheTimeMinutes(time: string): number {
  const match = TIME.exec(time);
  if (!match) {
    throw new AppError("validation_failed", "The time of day must be HH:MM", {
      details: { reason: "invalid_cache_policy", field: "time" },
    });
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/** La política que dice no guardar nada. Es la de una instalación que no configuró otra. */
export const NO_CACHE: CachePolicy = { kind: "none" };

/** Lo que dice una fila de la base: las tres columnas, todas vacías o con lo que pide su tipo. */
export interface CachePolicyColumns {
  readonly cachePolicy: string | null;
  readonly cacheSeconds: number | null;
  readonly cacheDailyAt: string | null;
}

function invalid(field: string, message: string): AppError {
  return new AppError("validation_failed", message, {
    details: { reason: "invalid_cache_policy", field },
  });
}

/**
 * Revisa una política que llega de fuera (la API) y la deja en su forma. Rechaza un tipo que no
 * existe, una duración fuera de rango, una hora mal escrita y cualquier dato que sobre.
 */
export function parseCachePolicy(raw: unknown): CachePolicy {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalid("policy", "The cache policy must be an object");
  }
  const input = raw as Record<string, unknown>;
  const kind = input.kind;
  const allowed = (...keys: string[]) => {
    for (const key of Object.keys(input)) {
      if (key !== "kind" && !keys.includes(key)) {
        throw invalid(key, "The cache policy has a field that does not belong to its kind");
      }
    }
  };
  switch (kind) {
    case "none":
    case "manual":
      allowed();
      return { kind };
    case "duration": {
      allowed("seconds");
      const seconds = input.seconds;
      if (
        typeof seconds !== "number" ||
        !Number.isInteger(seconds) ||
        seconds < CACHE_DURATION_MIN_SECONDS ||
        seconds > CACHE_DURATION_MAX_SECONDS
      ) {
        throw invalid("seconds", "The duration must be a whole number of seconds from 1 to a year");
      }
      return { kind, seconds };
    }
    case "daily_at": {
      allowed("time");
      if (!isCacheTime(input.time)) throw invalid("time", "The time of day must be HH:MM");
      return { kind, time: input.time };
    }
    default:
      throw invalid("kind", "The cache policy kind is not known");
  }
}

/** Las columnas que guardan una política. `null`: sin política propia, hereda. */
export function cachePolicyToColumns(policy: CachePolicy | null): CachePolicyColumns {
  if (policy === null) return { cachePolicy: null, cacheSeconds: null, cacheDailyAt: null };
  return {
    cachePolicy: policy.kind,
    cacheSeconds: policy.kind === "duration" ? policy.seconds : null,
    cacheDailyAt: policy.kind === "daily_at" ? policy.time : null,
  };
}

/**
 * La política que guardan las columnas, o `null` si no tiene propia. La base ya exige que las
 * tres vayan juntas; aquí un valor que no calza se trata como "sin política propia" y no como
 * una política a medias.
 */
export function cachePolicyFromColumns(columns: CachePolicyColumns): CachePolicy | null {
  try {
    switch (columns.cachePolicy) {
      case "none":
      case "manual":
        return { kind: columns.cachePolicy };
      case "duration":
        return parseCachePolicy({ kind: "duration", seconds: columns.cacheSeconds });
      case "daily_at":
        return parseCachePolicy({ kind: "daily_at", time: columns.cacheDailyAt });
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** De dónde sale la política que rige. */
export type CachePolicySource = "dataset" | "connection" | "installation";

/**
 * La política que rige: la del dataset; si no tiene, la de su conexión; si tampoco, la de la
 * instalación (que sin configurar es "sin caché": todo como antes de la caché).
 */
export function resolveCachePolicy(layers: {
  dataset: CachePolicy | null;
  connection: CachePolicy | null;
  installation: CachePolicy;
}): { policy: CachePolicy; source: CachePolicySource } {
  if (layers.dataset !== null) return { policy: layers.dataset, source: "dataset" };
  if (layers.connection !== null) return { policy: layers.connection, source: "connection" };
  return { policy: layers.installation, source: "installation" };
}

/** La política por defecto de la instalación, desde los segundos de su configuración. */
export function installationCachePolicy(defaultSeconds: number): CachePolicy {
  return defaultSeconds > 0 ? { kind: "duration", seconds: defaultSeconds } : NO_CACHE;
}
