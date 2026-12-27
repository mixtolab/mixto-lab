/**
 * Conexión a la base de configuración, una por proceso. En desarrollo se guarda en el objeto
 * global para que la recarga en caliente no abra un pool nuevo con cada cambio.
 *
 * El pool lleva los plazos de la configuración (ADR 0088): pedir una conexión, cada consulta de lo
 * corto y de lo largo, y las señales de vida de cada conexión.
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
