/**
 * Connection to the configuration database, one per process. In development it is kept in the
 * global object so that hot reload does not open a new pool with each change.
 *
 * The pool carries the configuration deadlines (ADR 0088): asking for a connection, each query of
 * the short and of the long, and the keepalive of each connection.
 */
import { createDatabase, type Database, databaseTimeoutsFromConfig } from "@mixto/db";
import { getConfig } from "./config";

const holder = globalThis as typeof globalThis & { __mixtoDb?: Database };

export function getDb(): Database {
  if (!holder.__mixtoDb) {
    const config = getConfig();
    holder.__mixtoDb = createDatabase(config.DATABASE_URL, {
      poolMax: config.DATABASE_POOL_MAX,
      ...databaseTimeoutsFromConfig(config),
    });
  }
  return holder.__mixtoDb;
}
