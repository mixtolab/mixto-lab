/**
 * Caché en la base de configuración (tabla `cache_entry`). Sirve con cualquier número de
 * instancias y en modo serverless, porque no guarda nada en el proceso.
 *
 * La hora sale de la base, para que todas las instancias vean vencer una entrada al mismo
 * tiempo aunque sus relojes difieran. Las pruebas pasan su propio reloj.
 */
import { cacheEntry, type DatabaseExecutor } from "@mixto/db";
import { and, eq, gt, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import {
  assertCacheKey,
  assertRenewTtl,
  assertTtl,
  type Cache,
  type CacheSetOptions,
  type Clock,
  encodeCacheOwner,
  encodeCacheValue,
  type JsonValue,
} from "./types";

export interface PostgresCacheOptions {
  /** Reloj propio; sin él se usa la hora de la base. */
  now?: Clock;
}

export function createPostgresCache(
  db: DatabaseExecutor,
  options: PostgresCacheOptions = {},
): Cache {
  const at = (): SQL =>
    options.now ? sql`${options.now().toISOString()}::timestamptz` : sql`now()`;

  // Vigente: no vence nunca, o vence después de ahora. Una fila vencida cuenta como ausente.
  const alive = (): SQL | undefined =>
    or(isNull(cacheEntry.expiresAt), gt(cacheEntry.expiresAt, at()));

  return {
    async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      assertCacheKey(key);
      const rows = await db
        .select({ value: cacheEntry.value })
        .from(cacheEntry)
        .where(and(eq(cacheEntry.key, key), alive()))
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : (JSON.parse(row.value) as T);
    },

    async set(key: string, value: JsonValue, setOptions?: CacheSetOptions): Promise<void> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const expiresAt =
        ttl === undefined ? sql`null` : sql`${at()} + make_interval(secs => ${ttl / 1000})`;
      await db
        .insert(cacheEntry)
        .values({ key, value: text, expiresAt, updatedAt: at() })
        .onConflictDoUpdate({
          target: cacheEntry.key,
          set: { value: text, expiresAt, updatedAt: at() },
        });
    },

    async setIfAbsent(
      key: string,
      value: JsonValue,
      setOptions?: CacheSetOptions,
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const expiresAt =
        ttl === undefined ? sql`null` : sql`${at()} + make_interval(secs => ${ttl / 1000})`;
      // Una sola sentencia: inserta, o pisa la entrada solo si ya venció. Con otra llamada a la
      // vez sobre la misma clave, la base hace esperar a la segunda hasta que la primera termina
      // y vuelve a mirar la condición, así que una sola recibe una fila de vuelta.
      const rows = await db
        .insert(cacheEntry)
        .values({ key, value: text, expiresAt, updatedAt: at() })
        .onConflictDoUpdate({
          target: cacheEntry.key,
          set: { value: text, expiresAt, updatedAt: at() },
          setWhere: sql`${cacheEntry.expiresAt} is not null and ${cacheEntry.expiresAt} <= ${at()}`,
        })
        .returning({ key: cacheEntry.key });
      return rows.length > 0;
    },

    async renewIfOwner(
      key: string,
      owner: string,
      renewOptions: { ttlMs: number },
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertRenewTtl(renewOptions);
      const text = encodeCacheOwner(owner);
      // Una sola sentencia: compara el dueño y el vencimiento y escribe en la misma fila. Si otra
      // llamada cambia la fila a la vez, la base hace esperar a esta hasta que la otra termina y
      // vuelve a evaluar la condición sobre la fila ya cambiada: nunca renueva el reclamo de otro.
      const rows = await db
        .update(cacheEntry)
        .set({ expiresAt: sql`${at()} + make_interval(secs => ${ttl / 1000})`, updatedAt: at() })
        .where(and(eq(cacheEntry.key, key), eq(cacheEntry.value, text), alive()))
        .returning({ key: cacheEntry.key });
      return rows.length > 0;
    },

    async releaseIfOwner(key: string, owner: string): Promise<boolean> {
      assertCacheKey(key);
      const text = encodeCacheOwner(owner);
      const rows = await db
        .delete(cacheEntry)
        .where(and(eq(cacheEntry.key, key), eq(cacheEntry.value, text), alive()))
        .returning({ key: cacheEntry.key });
      return rows.length > 0;
    },

    async delete(key: string): Promise<void> {
      assertCacheKey(key);
      await db.delete(cacheEntry).where(eq(cacheEntry.key, key));
    },

    async prune(): Promise<number> {
      const removed = await db
        .delete(cacheEntry)
        .where(lte(cacheEntry.expiresAt, at()))
        .returning({ key: cacheEntry.key });
      return removed.length;
    },
  };
}
