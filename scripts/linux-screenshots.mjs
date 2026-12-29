// Retakes the Linux reference screenshots, the ones CI compares (ADR 0260).
//
// Usage: pnpm capturas:linux
// It needs Docker and the walks' Postgres (`FLOWS_ADMIN_DATABASE_URL`). It builds the app, brings up the
// browser of the pinned image, runs the walks that compare screenshots and shuts the browser down.
// It only writes the `*-linux.png` that stopped matching or are missing: it does not touch the macOS ones, from
// any computer. Each change is looked at before committing it.
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { start } from "./e2e-browser.mjs";

/** The walks with screenshots: their test checks there are no screenshots in others. */
export const FILTER = "componentes";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Runs a command in view and says whether it went well. */
const runCommand = (args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn("pnpm", args, {
      cwd: ROOT,
      stdio: "inherit",
      env: { ...process.env, ...env },
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code === 0));
  });

async function resume() {
  // The walks use the test widgets: only this build carries them (ADR 0166).
  if (!(await runCommand(["build"], { MIXTO_BUILD_TEST_WIDGETS: "1" }))) return false;
  const { id, ws } = await start();
  try {
    return await runCommand(["--filter", "@mixto/web", "test:e2e", FILTER, "--update-snapshots"], {
      FLOWS_BROWSER_WS: ws,
    });
  } finally {
    execFileSync("docker", ["rm", "--force", id], { stdio: "ignore" });
  }
}

if (calledDirectly(import.meta.url)) {
  // A Ctrl-C also reaches the command that is running: it is waited for, to shut down the browser.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {});
  if (!(await resume())) process.exitCode = 1;
}
