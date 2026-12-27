/**
 * Contrato de la caché compartida. Toda implementación (memoria, Postgres y las que lleguen
 * después) cumple lo mismo y lo demuestra pasando la suite de conformidad de
 * `@mixto/platform/testing`.
 *
 * - Guarda valores JSON. Lo que se lee es una copia: cambiarla no cambia lo guardado.
 * - Un valor se guarda como lo dejaría `JSON.stringify` y se lee con `JSON.parse`, igual en
 *   todas las implementaciones (una fecha vuelve como texto).
 * - El vencimiento es opcional y va en milisegundos. Una entrada vencida no se devuelve.
 * - La clave es texto de 1 a 512 caracteres, sin caracteres de control. Quien guarda algo de
 *   un espacio de trabajo pone el espacio en la clave.
 * - Un reclamo (`setIfAbsent`) tiene dueño: el valor que guardó quien lo tomó. Renovarlo y
 *   soltarlo van con `renewIfOwner` y `releaseIfOwner`, que miran el valor y actúan en una sola
 *   operación atómica. Lo exigible a cada adaptador está en el ADR 0075.
 */
import { AppError } from "@mixto/core";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface CacheSetOptions {
  /** Cuánto vive la entrada, en milisegundos. Sin esto no vence. */
  ttlMs?: number;
}

export interface Cache {
  /** El valor guardado, o `undefined` si no existe o venció. */
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>;
  /** Guarda o reemplaza el valor de la clave. */
  set(key: string, value: JsonValue, options?: CacheSetOptions): Promise<void>;
  /**
   * Guarda el valor solo si la clave no existe (o ya venció), y dice si lo guardó. Es atómico
   * aunque lo llamen a la vez varias instancias: una sola recibe `true`. Sirve para reclamar un
   * trabajo (por ejemplo, "yo calculo este resultado") sin una tabla aparte.
   */
  setIfAbsent(key: string, value: JsonValue, options?: CacheSetOptions): Promise<boolean>;
  /**
   * Renueva un reclamo: si la clave existe, está vigente y su valor es `owner`, le da `ttlMs`
   * más desde ahora, sin cambiarle el valor, y devuelve `true`. En cualquier otro caso (no
   * existe, venció, o la tiene otro dueño) no toca nada y devuelve `false`: quien lo recibe sabe
   * que ya no es dueño. Comparar y escribir es una sola operación atómica, nunca leer y después
   * escribir. `owner` es un texto que no se repite entre procesos ni entre reclamos; se compara
   * con el valor tal como lo dejó `setIfAbsent` (ADR 0075).
   */
  renewIfOwner(key: string, owner: string, options: { ttlMs: number }): Promise<boolean>;
  /**
   * Suelta un reclamo: borra la clave solo si está vigente y su valor es `owner`, y dice si la
   * borró. Si venció, no existe o es de otro dueño no toca nada y devuelve `false`. Atómico,
   * igual que `renewIfOwner`.
   */
  releaseIfOwner(key: string, owner: string): Promise<boolean>;
  /** Borra la clave. Borrar una que no existe no es un error. */
  delete(key: string): Promise<void>;
  /** Borra las entradas vencidas y dice cuántas. La llama la tarea de limpieza. */
  prune(): Promise<number>;
}

/** Reloj de la caché. Las pruebas pasan uno propio para mover el tiempo. */
export type Clock = () => Date;

export const MAX_CACHE_KEY_LENGTH = 512;
// Los caracteres de control no sirven en una clave y algunos servicios los rechazan.
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function assertCacheKey(key: string): void {
  if (key.length === 0 || key.length > MAX_CACHE_KEY_LENGTH || hasControl(key)) {
    throw new AppError(
      "validation_failed",
      `Cache key must have 1 to ${MAX_CACHE_KEY_LENGTH} characters and no control characters`,
      { details: { reason: "invalid_cache_key" } },
    );
  }
}

export function assertTtl(options: CacheSetOptions | undefined): number | undefined {
  const ttl = options?.ttlMs;
  if (ttl === undefined) return undefined;
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new AppError("validation_failed", "Cache ttlMs must be a positive whole number", {
      details: { reason: "invalid_cache_ttl" },
    });
  }
  return ttl;
}

/** El plazo de una renovación: obligatorio, entero y positivo. */
export function assertRenewTtl(options: { ttlMs: number }): number {
  const ttl = assertTtl(options);
  if (ttl === undefined) {
    throw new AppError("validation_failed", "Cache ttlMs is required to renew", {
      details: { reason: "invalid_cache_ttl" },
    });
  }
  return ttl;
}

/**
 * El dueño de un reclamo tiene que ser un texto: se compara por su JSON, sin la ambigüedad del
 * orden de las claves de un objeto, y en un servicio con scripts (Redis) es una comparación de
 * texto. Devuelve el texto con que se guarda y se compara.
 */
export function encodeCacheOwner(owner: string): string {
  if (typeof owner !== "string") {
    throw new AppError("validation_failed", "Cache owner must be a string", {
      details: { reason: "invalid_cache_owner" },
    });
  }
  return encodeCacheValue(owner);
}

/** Pasa el valor a texto JSON. Rechaza lo que JSON no puede guardar tal cual. */
export function encodeCacheValue(value: JsonValue): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (cause) {
    throw new AppError("validation_failed", "Cache value is not valid JSON", {
      details: { reason: "invalid_cache_value" },
      cause,
    });
  }
  // `JSON.stringify(undefined)` no lanza: devuelve undefined.
  if (text === undefined) {
    throw new AppError("validation_failed", "Cache value is not valid JSON", {
      details: { reason: "invalid_cache_value" },
    });
  }
  return text;
}
