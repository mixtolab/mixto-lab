// The walks' browser, inside the official Playwright image (ADR 0260).
//
// The Linux reference screenshots depend on the fonts and libraries of the machine that
// draws. With the browser in an image pinned by its digest, CI and whoever regenerates a screenshot
// draw the same, without depending on what each machine brings that day. The app, the database and the
// walks still run on the computer: the browser reaches them through its own connection
// (`exposeNetwork` in `playwright.config.ts`).
//
// Usage: node scripts/e2e-browser.mjs
// It leaves the container running and writes `FLOWS_BROWSER_WS=ws://...` (on GitHub Actions it adds it to the
// environment of the following steps). It is shut down with the `docker rm -f` it also writes. Docker picks the port
// and the name: two runs on the same computer do not clash.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

/**
 * The image, with the version of the repo's `@playwright/test` (its test checks it) and the digest
 * of the index of its architectures. On upgrading Playwright both are changed and the screenshots are looked at.
 */
export const IMAGE =
  "mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27";
/** Always the same architecture as CI: on an ARM computer the fonts might be drawn differently. */
const ARCHITECTURE = "linux/amd64";
const PORT = 3000;
/** It only bounds how long to wait before reporting the failure; it decides nothing else. */
const TIMEOUT_MS = 120_000;

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The `playwright-core` folder the lockfile installed: the server is the same one as the client. */
export function serverFolder(root = ROOT) {
  let from = join(root, "apps", "web", "package.json");
  for (const pkg of ["@playwright/test", "playwright", "playwright-core"]) {
    from = createRequire(realpathSync(from)).resolve(`${pkg}/package.json`);
  }
  return dirname(realpathSync(from));
}

const docker = (args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * What the container wrote, on its two outputs: `docker logs` returns each on its own, and
 * the reason for a crash is usually on the error one.
 */
function logOf(id) {
  const r = spawnSync("docker", ["logs", id], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`The log of ${id} could not be read: ${r.stderr}`);
  return `${r.stdout}${r.stderr}`.trim();
}

/** Brings up the browser and returns the container's identifier and its address. */
export async function start() {
  const id = execFileSync(
    "docker",
    [
      "run",
      "--detach",
      "--init",
      `--platform=${ARCHITECTURE}`,
      "--user=pwuser",
      "--workdir=/home/pwuser",
      // Only this computer reaches the port.
      `--publish=127.0.0.1::${PORT}`,
      `--volume=${serverFolder()}:/playwright-core:ro`,
      IMAGE,
      "node",
      "/playwright-core/cli.js",
      "run-server",
      `--port=${PORT}`,
      "--host=0.0.0.0",
    ],
    // The progress of the image download is seen; the output is only the identifier.
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  ).trim();
  const deadlineAt = Date.now() + TIMEOUT_MS;
  while (!logOf(id).includes("Listening on")) {
    const aliveProcess = docker(["inspect", "--format={{.State.Running}}", id]) === "true";
    if (!aliveProcess || Date.now() > deadlineAt) {
      const logText = logOf(id);
      docker(["rm", "--force", id]);
      throw new Error(`The walks' browser did not end up listening:\n${logText}`);
    }
    await pause(500);
  }
  const address = docker(["port", id, `${PORT}/tcp`]).split("\n")[0];
  return { id, ws: `ws://${address}/` };
}

if (calledDirectly(import.meta.url)) {
  const { id, ws } = await start();
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `FLOWS_BROWSER_WS=${ws}\n`);
  console.log(`FLOWS_BROWSER_WS=${ws}`);
  console.log(`To shut it down: docker rm -f ${id.slice(0, 12)}`);
}
