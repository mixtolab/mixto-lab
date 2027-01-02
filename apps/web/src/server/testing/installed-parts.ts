/**
 * Before any test, the lists of installed widgets, connectors and agent tools are made, as `pnpm test` does. They are not
 * in the repo: with the ones of another day, Vitest called on its own tests the app without what was added since, and
 * says nothing.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = new URL("../../../../../scripts/generate-connectors.mjs", import.meta.url);

export default function setup(): void {
  // Its own process: the script is of the repo, not of the app, and it only writes what changed.
  execFileSync(process.execPath, [fileURLToPath(SCRIPT), "apps/web"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}
