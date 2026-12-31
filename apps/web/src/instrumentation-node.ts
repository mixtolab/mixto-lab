/**
 * Server startup in Node. Validates the configuration before serving requests: if a variable is
 * missing or has an invalid value, it writes which variable it is and stops the process.
 *
 * The rules live in `server/startup-config.ts`, the same as `ops/check-config.mjs`.
 *
 * In serverless mode, also, it compares the database with the migrations of this version (ADR
 * 0065): there the app does not migrate, whoever publishes does, and nothing else would prevent a
 * version that is not that of the database from serving it. If they do not match, or it cannot be
 * checked, it stops the process: the function does not start and serves no request.
 */
import { createLogger, isAppError } from "@mixto/core";
import { checkStartupConfig } from "./server/startup-config";

let runMode: string | undefined;
try {
  const { config, network, installation } = checkStartupConfig(process.env);
  createLogger({ level: config.LOG_LEVEL }).info("app.start", {
    runMode: config.RUN_MODE,
    cacheDriver: config.CACHE_DRIVER,
    filesDriver: config.FILES_DRIVER,
    connectorPrivateNetworks:
      typeof network.privateNetworks === "string" ? network.privateNetworks : "list",
    connectorInstallationServices: installation.destinations.length,
    connectorInstallationAllow: config.CONNECTOR_INSTALLATION_ALLOW,
  });
  // Only with the whole configuration accepted: if something failed above, it does not go on to the
  // migration comparison (the process is already ending; this does not depend on `exit` cutting the
  // execution).
  runMode = config.RUN_MODE;
} catch (error) {
  const logger = createLogger();
  if (isAppError(error)) {
    logger.error("app.config_invalid", { problems: error.details.problems });
    process.stderr.write(`${error.message}\n`);
  } else {
    logger.error("app.start_failed", { error });
  }
  process.exit(1);
}

if (runMode === "serverless") {
  try {
    const { checkStartupMigrations } = await import("./server/startup-migrations");
    await checkStartupMigrations();
  } catch (error) {
    // The message of these errors is already the one that can be shown: it brings neither the
    // database address nor paths. Any other error is not written as is (that of `pg` names the
    // server): only its class and code.
    const logger = createLogger();
    if (isAppError(error)) {
      // "Does not match" only when it was compared: whoever watches the log acts differently on
      // a database of another version than on one that could not be read.
      if (error.name === "MigrationJournalError") {
        logger.error("app.migrations_mismatch", { error: error.name });
      } else {
        const { code } = error.details;
        logger.error("app.migrations_check_failed", {
          error: error.name,
          ...(typeof code === "string" ? { errorCode: code } : {}),
        });
      }
      process.stderr.write(`${error.message}\n`);
    } else {
      logger.error("app.migrations_check_failed", unexpectedErrorFields(error));
    }
    process.exit(1);
  }
}

/**
 * What can be said of an error that was not expected, to be able to diagnose it without writing its
 * text (ADR 0065, "Changes from the review"): the class and the code. The class comes from whoever
 * built the error (a name in the code), not from its `name` property, which is any data. Both go
 * through a strict shape: what does not meet it is not written.
 */
function unexpectedErrorFields(error: unknown): { errorClass?: string; errorCode?: string } {
  if (typeof error !== "object" || error === null) return {};
  const fields: { errorClass?: string; errorCode?: string } = {};
  const constructorName: unknown = Object.getPrototypeOf(error)?.constructor?.name;
  if (typeof constructorName === "string" && /^[A-Z][A-Za-z0-9]{0,39}$/.test(constructorName)) {
    fields.errorClass = constructorName;
  }
  const code: unknown = "code" in error ? error.code : undefined;
  if (typeof code === "string" && /^[0-9A-Z_]{3,48}$/.test(code)) fields.errorCode = code;
  return fields;
}
