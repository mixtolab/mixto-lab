/**
 * Arranque del servidor en Node. Valida la configuración antes de atender peticiones: si falta
 * una variable o tiene un valor inválido, escribe qué variable es y detiene el proceso.
 *
 * Las reglas viven en `server/startup-config.ts`, las mismas que `ops/check-config.mjs`.
 *
 * En modo serverless, además, compara la base con las migraciones de esta versión (ADR 0065): ahí
 * la app no migra, lo hace quien publica, y nada más impediría que una versión que no es la de la
 * base la atienda. Si no calzan, o no se puede comprobar, detiene el proceso: la función no
 * arranca y no atiende ninguna petición.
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
  // Solo con toda la configuración aceptada: si algo falló arriba, no se sigue a la comparación de
  // migraciones (el proceso ya termina; esto no depende de que `exit` corte la ejecución).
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
    // El mensaje de estos errores ya es el que se puede mostrar: no trae la dirección de la base
    // ni rutas. Cualquier otro error no se escribe tal cual (el de `pg` nombra el servidor): solo
    // su clase y su código.
    const logger = createLogger();
    if (isAppError(error)) {
      logger.error("app.migrations_mismatch", { error: error.name });
      process.stderr.write(`${error.message}\n`);
    } else {
      logger.error("app.migrations_check_failed", unexpectedErrorFields(error));
    }
    process.exit(1);
  }
}

/**
 * Lo que se puede decir de un error que no se esperaba, para poder diagnosticarlo sin escribir su
 * texto (ADR 0065, "Cambios de la revisión"): la clase y el código. La clase sale de quien
 * construyó el error (un nombre del código), no de su propiedad `name`, que es un dato cualquiera.
 * Las dos pasan por una forma estricta: lo que no la cumple no se escribe.
 */
function unexpectedErrorFields(error: unknown): { errorClass?: string; errorCode?: string } {
  if (typeof error !== "object" || error === null) return {};
  const fields: { errorClass?: string; errorCode?: string } = {};
  const constructorName: unknown = Object.getPrototypeOf(error)?.constructor?.name;
  if (typeof constructorName === "string" && /^[A-Z][A-Za-z0-9]{0,39}$/.test(constructorName)) {
    fields.errorClass = constructorName;
  }
  const code: unknown = "code" in error ? error.code : undefined;
  if (typeof code === "string" && /^[0-9A-Z_]{3,40}$/.test(code)) fields.errorCode = code;
  return fields;
}
