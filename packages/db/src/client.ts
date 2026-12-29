import { type AppConfig, createLogger } from "@mixto/core";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { Pool, PoolConfig } from "pg";
import { type PoolTimeouts, TimedPool, type TimedPoolOptions } from "./pool";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema> & { $client: Pool };

/** The database or an open transaction: what a function that only queries and writes receives. */
export type DatabaseExecutor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export interface DatabaseOptions extends TimedPoolOptions {
  poolMax?: number;
  /** What to do when an idle connection drops. By default it is noted in the log. */
  onPoolError?: (error: Error) => void;
}

/**
 * What the pool hands the driver to connect. It is a single place: `createDatabase` opens the pool
 * with this, and the TLS rule of `transport.ts` builds a client with this same thing to read what
 * the driver is going to use (ADR 0120). If one day the pool adds something that changes how it
 * connects (an `ssl`, a `host`), the rule sees it without touching it.
 */
export function poolConfig(
  url: string,
  options: Pick<DatabaseOptions, "poolMax"> = {},
): PoolConfig {
  return { connectionString: url, max: options.poolMax ?? 10 };
}

/**
 * Opens the configuration database with a bounded pool, so that scaling the app does not exhaust
 * it.
 *
 * The deadlines (ADR 0088) are decided by whoever opens the database: the app takes them from its
 * configuration (`databaseTimeoutsFromConfig`). Without them, asking for a connection and each
 * statement wait without a deadline, as before; connections send keepalives all the same, with the
 * system's first notice, and their session carries all the same the settings that tell the server
 * to release a client that left (ADR 0134). The deadlines for retiring an expired connection and
 * the session's idle deadline have default values in the code (`pool.ts`); tests change them with
 * these options.
 */
export function createDatabase(url: string, options: DatabaseOptions = {}): Database {
  const pool = new TimedPool(poolConfig(url, options), {
    ...options,
    // If the cancellation of an expired statement does not reach the server (the request was not
    // delivered, or the server did not release the connection in time), what was running stays on
    // the server until it ends (ADR 0134): it is noted down.
    onCancelFailed:
      options.onCancelFailed ??
      ((sourceMessage) => createLogger().warn("db.cancel_failed", { sourceMessage })),
  });
  // If the database restarts, idle connections report it with an error. Without someone to receive
  // it, that notice brings down the process; the pool recovers on its own by opening new
  // connections.
  pool.on(
    "error",
    options.onPoolError ?? ((error) => createLogger().error("db.pool_error", { error })),
  );
  return drizzle(pool, { schema });
}

export async function closeDatabase(db: Database): Promise<void> {
  await db.$client.end();
}

/** The configuration variables with the database deadlines. */
export type DatabaseTimeoutConfig = Pick<
  AppConfig,
  | "DATABASE_CONNECT_TIMEOUT_SECONDS"
  | "DATABASE_QUERY_TIMEOUT_SECONDS"
  | "DATABASE_LONG_QUERY_TIMEOUT_SECONDS"
  | "DATABASE_KEEPALIVE_SECONDS"
>;

/**
 * The database deadlines as `createDatabase` asks for them, from the configuration (in seconds).
 */
export function databaseTimeoutsFromConfig(config: DatabaseTimeoutConfig): PoolTimeouts {
  return {
    connectTimeoutMs: config.DATABASE_CONNECT_TIMEOUT_SECONDS * 1000,
    queryTimeoutMs: config.DATABASE_QUERY_TIMEOUT_SECONDS * 1000,
    longQueryTimeoutMs: config.DATABASE_LONG_QUERY_TIMEOUT_SECONDS * 1000,
    keepAliveInitialDelayMs: config.DATABASE_KEEPALIVE_SECONDS * 1000,
  };
}
