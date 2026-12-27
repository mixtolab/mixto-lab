import { type AppConfig, createLogger } from "@mixto/core";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { Pool, PoolConfig } from "pg";
import { type PoolTimeouts, TimedPool, type TimedPoolOptions } from "./pool";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema> & { $client: Pool };

/** La base o una transacción abierta: lo que recibe una función que solo consulta y escribe. */
export type DatabaseExecutor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export interface DatabaseOptions extends TimedPoolOptions {
  poolMax?: number;
  /** Qué hacer cuando una conexión en reposo se cae. Por defecto se anota en el registro. */
  onPoolError?: (error: Error) => void;
}

/**
 * Lo que el pool le entrega al conductor para conectar. Es un solo lugar: `createDatabase` abre el
 * pool con esto, y la regla de TLS de `transport.ts` arma un cliente con esto mismo para leer lo
 * que el conductor va a usar (ADR 0120). Si algún día el pool suma algo que cambie cómo se
 * conecta (un `ssl`, un `host`), la regla lo ve sin tocarla.
 */
export function poolConfig(
  url: string,
  options: Pick<DatabaseOptions, "poolMax"> = {},
): PoolConfig {
  return { connectionString: url, max: options.poolMax ?? 10 };
}

/**
 * Abre la base de configuración con un pool acotado, para que escalar la app no la agote.
 *
 * Los plazos (ADR 0088) los decide quien abre la base: la app los saca de su configuración
 * (`databaseTimeoutsFromConfig`). Sin ellos, pedir una conexión y cada sentencia esperan sin
 * plazo, como antes; las conexiones mandan señales de vida igual, con el primer aviso del sistema,
 * y su sesión lleva igual los ajustes que le dicen al servidor que suelte a un cliente que se fue
 * (ADR 0134). Los plazos del retiro de una conexión vencida y el plazo ocioso de la sesión tienen
 * valores por omisión en el código (`pool.ts`); las pruebas los cambian con estas opciones.
 */
export function createDatabase(url: string, options: DatabaseOptions = {}): Database {
  const pool = new TimedPool(poolConfig(url, options), {
    ...options,
    // Si el corte de una sentencia vencida no llega al servidor (el pedido no se entregó, o el
    // servidor no soltó la conexión a tiempo), lo que corría sigue en el servidor hasta que termina
    // (ADR 0134): queda anotado.
    onCancelFailed:
      options.onCancelFailed ??
      ((sourceMessage) => createLogger().warn("db.cancel_failed", { sourceMessage })),
  });
  // Si la base se reinicia, las conexiones en reposo avisan con un error. Sin alguien que lo
  // reciba, ese aviso tumba el proceso; el pool se recupera solo abriendo conexiones nuevas.
  pool.on(
    "error",
    options.onPoolError ?? ((error) => createLogger().error("db.pool_error", { error })),
  );
  return drizzle(pool, { schema });
}

export async function closeDatabase(db: Database): Promise<void> {
  await db.$client.end();
}

/** Las variables de la configuración con los plazos de la base. */
export type DatabaseTimeoutConfig = Pick<
  AppConfig,
  | "DATABASE_CONNECT_TIMEOUT_SECONDS"
  | "DATABASE_QUERY_TIMEOUT_SECONDS"
  | "DATABASE_LONG_QUERY_TIMEOUT_SECONDS"
  | "DATABASE_KEEPALIVE_SECONDS"
>;

/** Los plazos de la base como los pide `createDatabase`, desde la configuración (en segundos). */
export function databaseTimeoutsFromConfig(config: DatabaseTimeoutConfig): PoolTimeouts {
  return {
    connectTimeoutMs: config.DATABASE_CONNECT_TIMEOUT_SECONDS * 1000,
    queryTimeoutMs: config.DATABASE_QUERY_TIMEOUT_SECONDS * 1000,
    longQueryTimeoutMs: config.DATABASE_LONG_QUERY_TIMEOUT_SECONDS * 1000,
    keepAliveInitialDelayMs: config.DATABASE_KEEPALIVE_SECONDS * 1000,
  };
}
