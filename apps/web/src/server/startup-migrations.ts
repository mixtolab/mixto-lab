/**
 * La comprobación de las migraciones al arrancar en modo serverless (ADR 0065): la base tiene que
 * ser la que describen los archivos que trae esta versión. Usa el pool de la app, así que la
 * conexión que abre es la que la primera petición va a usar.
 */
import { checkMigrations, MigrationCheckError } from "@mixto/db";
import { getDb } from "./db";
import { migrationsFolder } from "./migrations-folder";

export async function checkStartupMigrations(cwd?: string): Promise<void> {
  const folder = migrationsFolder(cwd);
  if (folder === undefined) throw new MigrationCheckError("files", undefined);
  await checkMigrations(getDb().$client, folder);
}
