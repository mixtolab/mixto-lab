import { defineConfig, devices } from "@playwright/test";
import {
  FLOWS,
  FLOWS_DESKTOP,
  FLOWS_HTTPS,
  FLOWS_S3,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_OIDC,
  FLOWS_WITH_TEST_CONNECTORS,
  type FlowsInstance,
} from "./e2e/env";

/**
 * The browser inside the pinned Playwright image (`scripts/e2e-browser.mjs`, ADR 0260).
 * Without this variable that of the machine is used, as on a Mac.
 */
const BROWSER_WS = process.env.FLOWS_BROWSER_WS;

/**
 * End-to-end walkthroughs (F0, tasks 16 and 20). They run against the already built app and a
 * database of their own that `e2e/serve.ts` creates from scratch. They go one at a time: they share
 * the same installation and each walkthrough leaves it empty before starting.
 *
 * Six installations are raised: the usual one, without mail; one with mail configured that only
 * the walkthrough of recovering the password by mail uses; one with a fake connector instead of the
 * installed ones, which only the multi-line secret walkthrough uses; one configured with an https
 * address, for the headers that only go with https; one with an identity provider, for the
 * walkthrough of signing in with a provider; and one as the desktop app starts it. With a test S3 service (`TEST_S3_*`) two more are
 * raised in serverless mode: one for long queries through the queue and another configured with an
 * https address, for the headers.
 *
 * Each run takes free ports on starting (`e2e/puertos.ts`), so two copies of the repo can run at
 * once, each with its Postgres. If they share Postgres, the second does not start: the installation
 * databases are named the same (ADR 0235).
 */
function server(which: FlowsInstance, argument: string) {
  return {
    // With `node --import tsx` and not with the `tsx` command: that one leaves a process in between
    // that kills `serve.ts` if it does not answer the shutdown notice within 30 ms, and its
    // temporary folders are left.
    command: `node --import tsx e2e/serve.ts ${argument}`.trim(),
    url: `${which.url}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe" as const,
    stderr: "pipe" as const,
    env: { PORT: String(which.port) },
    // With notice before killing it, `serve.ts` closes its app and deletes its temporary folders.
    gracefulShutdown: { signal: "SIGTERM" as const, timeout: 10_000 },
  };
}

export default defineConfig({
  testDir: "./e2e",
  // Before the first walkthrough: that the database user can do what the walkthroughs ask. If not,
  // what is missing is said instead of failing (or passing without looking) walkthrough by
  // walkthrough.
  globalSetup: ["./e2e/permisos.ts", "./e2e/roles-antes.ts"],
  // After the last walkthrough, also if one failed: deletes what they left and checks that the
  // server's read roles did not grow.
  globalTeardown: "./e2e/roles-despues.ts",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  // The captures carry the system where they are drawn, not that of whoever runs the walkthroughs:
  // with the image browser they are Linux ones, also on regenerating them from a Mac.
  ...(BROWSER_WS
    ? {
        snapshotPathTemplate:
          "{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}-linux{ext}",
      }
    : {}),
  use: {
    baseURL: FLOWS.url,
    locale: "es-ES",
    trace: "off",
    screenshot: "only-on-failure",
    // The image browser reaches the installations of this machine through the same connection.
    ...(BROWSER_WS
      ? { connectOptions: { wsEndpoint: BROWSER_WS, exposeNetwork: "<loopback>" } }
      : {}),
    // On a machine with the browser already installed at another path it is indicated with
    // FLOWS_CHROMIUM_PATH.
    launchOptions: process.env.FLOWS_CHROMIUM_PATH
      ? { executablePath: process.env.FLOWS_CHROMIUM_PATH }
      : {},
  },
  projects: [{ name: "escritorio", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    server(FLOWS, ""),
    server(FLOWS_WITH_MAIL, "correo"),
    server(FLOWS_WITH_TEST_CONNECTORS, "conectores"),
    server(FLOWS_HTTPS, "https"),
    server(FLOWS_WITH_OIDC, "proveedor"),
    server(FLOWS_DESKTOP, "escritorio"),
    ...(FLOWS_S3
      ? [server(FLOWS_SERVERLESS, "serverless"), server(FLOWS_SERVERLESS_HTTPS, "serverless-https")]
      : []),
  ],
});
