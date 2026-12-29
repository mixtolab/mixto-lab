/**
 * Installation configuration, read and validated once per process. The startup
 * (instrumentation-node.ts) already stopped the app if something was missing.
 */
import { type AppConfig, loadConfig } from "@mixto/core";

let cached: AppConfig | undefined;

export function getConfig(): AppConfig {
  cached ??= loadConfig(process.env);
  return cached;
}

/** Whether the app is served over https: its address (`APP_URL`) says so, in both modes. */
export function servedOverHttps(): boolean {
  return /^https:/i.test(getConfig().APP_URL);
}
