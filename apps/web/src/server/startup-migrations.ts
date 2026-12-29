/**
 * The check of the migrations on startup in serverless mode (ADR 0065): the database has to be the
 * one described by the files this version brings. It uses the app pool, so the connection it opens
 * is the one the first request is going to use.
 */
import { checkMigrations, MigrationCheckError } from "@mixto/db";
import { getDb } from "./db";
import { migrationsFolder } from "./migrations-folder";

export async function checkStartupMigrations(cwd?: string): Promise<void> {
  const folder = migrationsFolder(cwd);
  if (folder === undefined) throw new MigrationCheckError("files", undefined);
  await checkMigrations(getDb().$client, folder);
}
