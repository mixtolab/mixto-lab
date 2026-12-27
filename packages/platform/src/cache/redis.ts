/**
 * Caché en Redis (tarea 29 de F1, ADR 0097). Cumple el mismo contrato que la de Postgres y pasa la
 * misma suite de conformidad. Sirve con cualquier número de instancias y en modo serverless,
 * porque no guarda nada en el proceso.
 *
 * - **Cada operación es un script de Lua**, que Redis corre sin interrupción: comparar el dueño de
 *   un reclamo, la vigencia y escribir o borrar es un solo paso del servicio (ADR 0075). Nada
 *   lee y después escribe desde aquí.
 * - **El reloj es el de Redis** (`TIME`, dentro del mismo script). Las instancias de la app, con
 *   relojes distintos, ven vencer una entrada en el mismo instante. Las pruebas pasan un reloj
 *   propio (`now`), igual que con Postgres: el script lo recibe y no lee `TIME`.
 * - **El vencimiento va guardado junto al valor** (campo `e`, en milisegundos) y se compara en el
 *   script. Además la clave lleva `PEXPIREAT` a ese mismo instante, para que Redis borre sola lo
 *   que venció; con el reloj de Redis las dos cosas coinciden. Un reloj propio es solo de pruebas
 *   y tiene que ir adelantado del real (si no, Redis borraría la clave al escribirla).
 * - **Plazos en el cliente** (ADR 0083 y 0088): conectar, cada comando y las señales de vida de la
 *   conexión. Un Redis que no contesta corta la operación y cierra su conexión; nada queda en
 *   cola sin conexión ni se reenvía al volver (una operación dada por fallida no se aplica
 *   después por ese camino).
 *
 * Qué no puede evitar ningún cliente: los bytes que ya salieron hacia un Redis que no contestaba
 * pueden ejecutarse cuando despierte. Para un reclamo (`setIfAbsent`) eso es un reclamo que nadie
 * calcula, y vence solo en su plazo; nunca un dato perdido ni cambiado (ADR 0097).
 */
import { AppError, readRedisUrl } from "@mixto/core";
import { Redis } from "ioredis";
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

/** Antes de cada clave. Separa lo de la caché de cualquier otro uso que tenga ese Redis. */
export const REDIS_CACHE_KEY_PREFIX = "mixto:cache:";

export interface RedisCacheOptions {
  /** `redis://[usuario:clave@]servidor[:puerto][/base]`, o `rediss://`. Nunca se escribe en un error. */
  url: string;
  /** Cuánto se espera a que la conexión esté lista, en milisegundos. */
  connectTimeoutMs: number;
  /** Cuánto se espera la respuesta de cada comando, en milisegundos. Al vencer, la conexión se cierra. */
  commandTimeoutMs: number;
  /** Cuánto sin tráfico antes del primer aviso de vida de la conexión, en milisegundos. */
  keepAliveMs: number;
  /** Prefijo de las claves; por defecto `REDIS_CACHE_KEY_PREFIX`. */
  keyPrefix?: string;
  /** Reloj propio. Solo para pruebas: sin él, el reloj es el de Redis. */
  now?: Clock;
}

export interface RedisCache extends Cache {
  /** Cierra la conexión. La caché no se usa después. */
  close(): Promise<void>;
}

// Lo común a los scripts. `now` llega como texto en milisegundos, o vacío para leer `TIME`. Los
// números que vuelven a ser texto pasan por `%.0f`: el formato corriente de Lua los pondría con
// exponente y Redis no lo aceptaría.
const PRELUDE = `
local function now_ms(arg)
  if arg ~= '' then return tonumber(arg) end
  local t = redis.call('TIME')
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
local function alive(key, now)
  local f = redis.call('HMGET', key, 'v', 'e')
  if f[1] == false then return false end
  if f[2] ~= false and tonumber(f[2]) <= now then return false end
  return true
end
local function expiry(now, ttl)
  if ttl == '' then return '' end
  return string.format('%.0f', now + tonumber(ttl))
end
local function put(key, json, expires)
  redis.call('DEL', key)
  if expires == '' then
    redis.call('HSET', key, 'v', json)
  else
    redis.call('HSET', key, 'v', json, 'e', expires)
    redis.call('PEXPIREAT', key, expires)
  end
end
`;

// Todos reciben la clave en KEYS[1] y "ahora" en ARGV[1].
const SCRIPTS = {
  get: `
local now = now_ms(ARGV[1])
if alive(KEYS[1], now) then return redis.call('HGET', KEYS[1], 'v') end
return false`,
  // ARGV[2] valor, ARGV[3] plazo en ms o vacío.
  set: `
local now = now_ms(ARGV[1])
put(KEYS[1], ARGV[2], expiry(now, ARGV[3]))
return 1`,
  setIfAbsent: `
local now = now_ms(ARGV[1])
if alive(KEYS[1], now) then return 0 end
put(KEYS[1], ARGV[2], expiry(now, ARGV[3]))
return 1`,
  // ARGV[2] dueño (su JSON), ARGV[3] plazo en ms.
  renewIfOwner: `
local now = now_ms(ARGV[1])
if not alive(KEYS[1], now) then return 0 end
if redis.call('HGET', KEYS[1], 'v') ~= ARGV[2] then return 0 end
local expires = expiry(now, ARGV[3])
redis.call('HSET', KEYS[1], 'e', expires)
redis.call('PEXPIREAT', KEYS[1], expires)
return 1`,
  releaseIfOwner: `
local now = now_ms(ARGV[1])
if not alive(KEYS[1], now) then return 0 end
if redis.call('HGET', KEYS[1], 'v') ~= ARGV[2] then return 0 end
redis.call('DEL', KEYS[1])
return 1`,
  // Borra la clave solo si venció (y todavía está).
  pruneOne: `
local now = now_ms(ARGV[1])
if redis.call('EXISTS', KEYS[1]) == 1 and not alive(KEYS[1], now) then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0`,
} as const;

const COMMAND_NAMES = {
  get: "mixtoCacheGet",
  set: "mixtoCacheSet",
  setIfAbsent: "mixtoCacheSetIfAbsent",
  renewIfOwner: "mixtoCacheRenewIfOwner",
  releaseIfOwner: "mixtoCacheReleaseIfOwner",
  pruneOne: "mixtoCachePruneOne",
} as const;

interface CacheCommands {
  mixtoCacheGet(key: string, now: string): Promise<string | null>;
  mixtoCacheSet(key: string, now: string, json: string, ttl: string): Promise<number>;
  mixtoCacheSetIfAbsent(key: string, now: string, json: string, ttl: string): Promise<number>;
  mixtoCacheRenewIfOwner(key: string, now: string, owner: string, ttl: string): Promise<number>;
  mixtoCacheReleaseIfOwner(key: string, now: string, owner: string): Promise<number>;
  mixtoCachePruneOne(key: string, now: string): Promise<number>;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new AppError("config_invalid", `${name} must be a positive whole number of milliseconds`);
  }
}

/** Escapa lo que `SCAN MATCH` toma como patrón, para que el prefijo valga solo como texto. */
function escapeGlob(text: string): string {
  return text.replace(/[\\*?[\]]/g, "\\$&");
}

export function createRedisCache(options: RedisCacheOptions): RedisCache {
  assertPositiveInteger("Redis connect timeout", options.connectTimeoutMs);
  assertPositiveInteger("Redis command timeout", options.commandTimeoutMs);
  assertPositiveInteger("Redis keep-alive", options.keepAliveMs);
  const target = readRedisUrl(options.url);
  // Lo que se dice no repite la dirección: puede traer la clave.
  if (target === undefined) {
    throw new AppError("config_invalid", "REDIS_URL is not a valid redis:// or rediss:// address");
  }
  const prefix = options.keyPrefix ?? REDIS_CACHE_KEY_PREFIX;

  const client = new Redis({
    host: target.host,
    port: target.port,
    db: target.db,
    ...(target.username === undefined ? {} : { username: target.username }),
    ...(target.password === undefined ? {} : { password: target.password }),
    ...(target.tls ? { tls: {} } : {}),
    // No abre ningún socket hasta la primera operación: armar la caché (importar el módulo, el
    // arranque, `pnpm build`) no conecta.
    lazyConnect: true,
    connectTimeout: options.connectTimeoutMs,
    keepAlive: options.keepAliveMs,
    // Cada comando espera su respuesta como mucho `commandTimeoutMs`. `commandTimeout` solo
    // rechaza la promesa; lo que suelta la conexión es `socketTimeout`: sin datos en ese plazo
    // mientras hay un comando esperando, destruye el socket y Redis vuelve a conectarse.
    commandTimeout: options.commandTimeoutMs,
    socketTimeout: options.commandTimeoutMs,
    // Lo que no se pudo enviar o no se contestó no se guarda para después: sin cola mientras no
    // hay conexión y sin reenviar lo que quedó en vuelo al reconectar. Una operación dada por
    // fallida no se aplica más tarde por este camino.
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    // Sin la comprobación de carga (`INFO`) al conectar: es un comando más que podría quedar sin
    // respuesta. Un Redis que todavía carga contesta un error a la operación, y esta vuelve a
    // intentarlo cuando quien la pide lo decide.
    enableReadyCheck: false,
    // No le cuenta al servidor qué cliente es (`CLIENT SETINFO`): un comando menos al conectar.
    disableClientInfo: true,
    // Entre un intento de reconexión y el siguiente pasa más cada vez, hasta un cuarto del plazo
    // de conectar: así una operación que espera la conexión alcanza a ver varios intentos antes
    // de rendirse, y un Redis que vuelve se nota pronto.
    retryStrategy: (attempt: number) =>
      Math.min(attempt * 50, Math.max(50, options.connectTimeoutMs / 4)),
  });
  // Un aviso de error sin quien lo escuche tumba el proceso. El fallo llega a quien pidió la
  // operación, con su error; aquí no hay nada más que hacer con él.
  client.on("error", () => {});
  for (const [name, lua] of Object.entries(SCRIPTS)) {
    client.defineCommand(COMMAND_NAMES[name as keyof typeof COMMAND_NAMES], {
      numberOfKeys: 1,
      lua: PRELUDE + lua,
    });
  }
  const commands = client as Redis & CacheCommands;

  const nowArgument = (): string => {
    if (options.now === undefined) return "";
    const at = options.now().getTime();
    if (!Number.isFinite(at)) {
      throw new AppError("config_invalid", "The cache clock returned an invalid date");
    }
    return String(Math.trunc(at));
  };
  const name = (key: string): string => prefix + key;

  function unavailable(cause: unknown, reason: "storage_operation_timeout" | "cache_unavailable") {
    return new AppError(
      "internal",
      reason === "storage_operation_timeout"
        ? "The cache did not answer in time"
        : "The cache is not available",
      {
        details: {
          reason,
          ...(reason === "storage_operation_timeout" ? { limitMs: options.commandTimeoutMs } : {}),
        },
        cause,
      },
    );
  }

  // Espera, con plazo, a que la conexión esté lista. Quien llega con la conexión caída no
  // encola un comando (no hay cola): espera aquí, junto con los demás, y falla en el plazo.
  let waiting: Promise<void> | undefined;
  function ready(): Promise<void> {
    if (client.status === "ready") return Promise.resolve();
    if (client.status === "end") {
      return Promise.reject(new AppError("internal", "The cache connection is closed"));
    }
    waiting ??= new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        client.off("ready", onReady);
        client.off("end", onEnd);
        waiting = undefined;
      };
      const onReady = () => {
        done();
        resolve();
      };
      const onEnd = () => {
        done();
        reject(new AppError("internal", "The cache connection is closed"));
      };
      client.on("ready", onReady);
      client.on("end", onEnd);
      timer = setTimeout(() => {
        done();
        // Lo que quede a medias (el servidor aceptó y no contesta, o no llegó a aceptar) lo corta el
        // propio cliente con sus plazos y vuelve a abrirse solo; aquí solo se deja de esperar.
        reject(unavailable(new Error("Connection timed out"), "storage_operation_timeout"));
      }, options.connectTimeoutMs);
      if (client.status === "wait") client.connect().catch(() => {});
    });
    return waiting;
  }

  async function run<T>(work: () => Promise<T>): Promise<T> {
    await ready();
    try {
      return await work();
    } catch (error) {
      if (error instanceof AppError) throw error;
      const timedOut = error instanceof Error && error.message === "Command timed out";
      throw unavailable(error, timedOut ? "storage_operation_timeout" : "cache_unavailable");
    }
  }

  const ttlArgument = (ttl: number | undefined): string => (ttl === undefined ? "" : String(ttl));

  return {
    async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      assertCacheKey(key);
      const now = nowArgument();
      const text = await run(() => commands.mixtoCacheGet(name(key), now));
      return text === null ? undefined : (JSON.parse(text) as T);
    },

    async set(key: string, value: JsonValue, setOptions?: CacheSetOptions): Promise<void> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const now = nowArgument();
      await run(() => commands.mixtoCacheSet(name(key), now, text, ttlArgument(ttl)));
    },

    async setIfAbsent(
      key: string,
      value: JsonValue,
      setOptions?: CacheSetOptions,
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertTtl(setOptions);
      const text = encodeCacheValue(value);
      const now = nowArgument();
      const result = await run(() =>
        commands.mixtoCacheSetIfAbsent(name(key), now, text, ttlArgument(ttl)),
      );
      return result === 1;
    },

    async renewIfOwner(
      key: string,
      owner: string,
      renewOptions: { ttlMs: number },
    ): Promise<boolean> {
      assertCacheKey(key);
      const ttl = assertRenewTtl(renewOptions);
      const text = encodeCacheOwner(owner);
      const now = nowArgument();
      const result = await run(() =>
        commands.mixtoCacheRenewIfOwner(name(key), now, text, String(ttl)),
      );
      return result === 1;
    },

    async releaseIfOwner(key: string, owner: string): Promise<boolean> {
      assertCacheKey(key);
      const text = encodeCacheOwner(owner);
      const now = nowArgument();
      const result = await run(() => commands.mixtoCacheReleaseIfOwner(name(key), now, text));
      return result === 1;
    },

    async delete(key: string): Promise<void> {
      assertCacheKey(key);
      await run(() => client.del(name(key)));
    },

    /**
     * Redis borra solo lo que vence (la clave lleva `PEXPIREAT`), así que en producción casi no
     * queda nada que limpiar. Recorre las claves de la caché por tandas (`SCAN`, nunca `KEYS`) y
     * borra lo que ya venció y sigue ahí, que es lo que pasa con un reloj propio. Cuesta lo que
     * tarda recorrer la base de Redis, una vez por llamada.
     */
    async prune(): Promise<number> {
      const now = nowArgument();
      const pattern = `${escapeGlob(prefix)}*`;
      let cursor = "0";
      let removed = 0;
      do {
        const [next, keys] = await run(() => client.scan(cursor, "MATCH", pattern, "COUNT", 500));
        cursor = next;
        if (keys.length > 0) {
          const results = await run(() =>
            Promise.all(keys.map((key) => commands.mixtoCachePruneOne(key, now))),
          );
          removed += results.reduce((sum, result) => sum + result, 0);
        }
      } while (cursor !== "0");
      return removed;
    },

    async close(): Promise<void> {
      client.disconnect();
    },
  };
}
