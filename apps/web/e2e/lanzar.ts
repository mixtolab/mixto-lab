/**
 * Lanza la app armada como proceso propio de los recorridos. Muere con quien la lanzó, también si
 * a éste lo matan sin aviso: al morir se cierra el canal entre los dos y la app sale (ADR 0235).
 * Así no queda un servidor huérfano después de una corrida cortada.
 */
import { type ChildProcess, spawn } from "node:child_process";

export const GUARDIA = `data:text/javascript,${encodeURIComponent(
  "process.on('disconnect', () => process.exit(1)); process.channel?.unref();",
)}`;

export function lanzarApp(
  env: NodeJS.ProcessEnv,
  options: { salida?: "pipe" | "inherit"; preload?: readonly string[] } = {},
): ChildProcess {
  const salida = options.salida ?? "pipe";
  return spawn(
    process.execPath,
    ["--import", GUARDIA, ...(options.preload ?? []), ".next/standalone/apps/web/server.js"],
    { env, stdio: ["ignore", salida, salida, "ipc"] },
  );
}
