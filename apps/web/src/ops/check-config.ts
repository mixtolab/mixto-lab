/**
 * Console command for whoever operates: says whether this version would start with the
 * configuration there is, without connecting to anything. `install.sh` runs it before stopping the
 * previous version.
 *
 * node ops/check-config.mjs
 *
 * It ends with 0 if the app would start and 1 if not. It writes what is not valid, naming each
 * variable and never its value.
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
