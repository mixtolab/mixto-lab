import { createLogger } from "@mixto/core";
import { closeDatabase, createDatabase } from "../client";
import { runMigrations } from "../migrate";
import { readDatabaseCommandConfig } from "../transport";

const log = createLogger();
// Before connecting, the app's rules: the credential that migrates is the one that can change the
// schema.
const config = readDatabaseCommandConfig(process.env);
if (!config.ok) {
  log.error("db.migrate_failed", { problems: config.problems });
  process.exit(1);
}
const db = createDatabase(config.databaseUrl);
try {
  await runMigrations(db);
  log.info("db.migrated");
} catch (error) {
  log.error("db.migrate_failed", { error });
  process.exitCode = 1;
} finally {
  await closeDatabase(db);
}
