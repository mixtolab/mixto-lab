/**
 * Launches the built app as a process of the walkthroughs' own. It dies with whoever launched it,
 * also if that one is killed without warning: on dying the channel between the two closes and the
 * app exits (ADR 0235). That way no orphan server is left after a cut run.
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
