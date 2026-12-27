/**
 * Configuración de la instalación, leída y validada una vez por proceso. El arranque
 * (instrumentation-node.ts) ya detuvo la app si algo faltaba.
 */
import { type AppConfig, loadConfig } from "@mixto/core";

let cached: AppConfig | undefined;

export function getConfig(): AppConfig {
  cached ??= loadConfig(process.env);
  return cached;
}

/** Si la app se sirve por https: lo dice su dirección (`APP_URL`), en los dos modos. */
export function servedOverHttps(): boolean {
  return /^https:/i.test(getConfig().APP_URL);
}
