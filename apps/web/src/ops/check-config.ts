/**
 * Comando de consola de quien opera: dice si esta versión arrancaría con la configuración que hay,
 * sin conectar a nada. `install.sh` lo corre antes de detener la versión anterior.
 *
 *   node ops/check-config.mjs
 *
 * Termina con 0 si la app arrancaría y 1 si no. Escribe lo que no vale, nombrando cada variable y
 * nunca su valor.
 */
import { createLogger, isAppError } from "@mixto/core";
import { checkStartupConfig } from "../server/startup-config";

export function runCheckConfigCommand(
  env: Record<string, string | undefined>,
  err: (line: string) => void,
): number {
  try {
    checkStartupConfig(env);
    return 0;
  } catch (error) {
    if (isAppError(error)) err(error.message);
    else createLogger({ sink: err }).error("ops.check_config.failed", { error });
    return 1;
  }
}
