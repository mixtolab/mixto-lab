/**
 * Comando de consola para quien opera la instalación: genera el enlace con el que una persona
 * elige otra contraseña, cuando nadie puede generarlo desde la pantalla (la única propietaria de
 * una instalación sin correo, o quien perdió su casilla en una instalación con correo).
 *
 *   node ops/reset-link.mjs <correo>
 *
 * Lee solo `DATABASE_URL`, `APP_URL` y `PLAINTEXT_NETWORKS`. Escribe el enlace solo, en una línea, en la salida
 * estándar: es lo único que lleva el token. Lo demás va a la salida de errores como registro en
 * JSON, sin el token. El comando no pide, no muestra ni guarda contraseñas: la persona elige la
 * suya al abrir el enlace, que sirve una sola vez y vence a los 30 minutos, contados con el
 * reloj de la base.
 *
 * Termina con 0 si generó el enlace, 1 si no pudo (configuración, cuenta o base) y 2 si se lo
 * llamó mal.
 */
import { type ConfigProblem, configSchema, createLogger } from "@mixto/core";
import { closeDatabase, createDatabase, type Database, readDatabaseCommandConfig } from "@mixto/db";
import { createResetLinkAsOperator, resetLink } from "../server/auth/password-reset";

export interface CommandIo {
  /** Salida estándar: solo el enlace. */
  out: (line: string) => void;
  /** Salida de errores: el registro en JSON. */
  err: (line: string) => void;
}

export const USAGE = "reset-link <email>";

const commandConfig = configSchema.pick({ APP_URL: true });

/**
 * Las variables que usa el comando, con las mismas reglas que al arrancar la app: también la base
 * cifrada si está en otra máquina y los certificados comprobados (`readDatabaseCommandConfig`).
 */
function readConfig(
  env: Record<string, string | undefined>,
): { ok: true; databaseUrl: string; appUrl: string } | { ok: false; problems: ConfigProblem[] } {
  const database = readDatabaseCommandConfig(env);
  const appUrl = env.APP_URL?.trim() || undefined;
  const app = commandConfig.safeParse({ APP_URL: appUrl });
  if (database.ok && app.success) {
    return { ok: true, databaseUrl: database.databaseUrl, appUrl: app.data.APP_URL };
  }
  const problems = database.ok ? [] : [...database.problems];
  if (!app.success) {
    for (const issue of app.error.issues) {
      // El mensaje de la validación nunca repite el valor.
      problems.push({
        variable: "APP_URL",
        problem: appUrl === undefined ? "is missing" : issue.message,
      });
    }
  }
  return { ok: false, problems };
}

export async function runResetLinkCommand(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: CommandIo,
  /** Solo para las pruebas. Sin él, el vencimiento se cuenta con el reloj de la base. */
  now?: () => Date,
): Promise<number> {
  const log = createLogger({ sink: io.err, bindings: { command: "reset-link" } });
  const args = argv.filter((arg) => arg !== "--");
  const [email] = args;
  if (args.length !== 1 || email === undefined || email.startsWith("-") || !email.includes("@")) {
    log.error("ops.reset_link.usage", { usage: USAGE });
    return 2;
  }
  const config = readConfig(env);
  if (!config.ok) {
    log.error("ops.reset_link.config_invalid", { problems: config.problems });
    return 1;
  }

  let db: Database | undefined;
  try {
    db = createDatabase(config.databaseUrl, {
      poolMax: 1,
      onPoolError: (error) => log.error("db.pool_error", { error }),
    });
    const created = await createResetLinkAsOperator(db, { email }, now?.());
    if (!created) {
      log.error("ops.reset_link.no_account", { email });
      return 1;
    }
    io.out(resetLink(config.appUrl, created.token));
    // Lo que queda en el registro de quien opera: de quién es el enlace y hasta cuándo vale.
    log.info("ops.reset_link.created", {
      userId: created.userId,
      email: created.email,
      expiresAt: created.expiresAt,
      auditedWorkspaces: created.workspaces,
    });
    if (created.signsInWithProvider) {
      // No se le niega el enlace: quien opera puede necesitarlo si el proveedor no responde.
      log.warn("ops.reset_link.signs_in_with_provider", {
        userId: created.userId,
        hint: "This person signs in with the identity provider and would not notice a new password. Check who asked for the link before handing it over.",
      });
    }
    return 0;
  } catch (error) {
    log.error("ops.reset_link.failed", { error });
    return 1;
  } finally {
    if (db) await closeDatabase(db).catch(() => undefined);
  }
}
