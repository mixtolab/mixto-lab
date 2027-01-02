import { fileURLToPath } from "node:url";
import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

const gate = connectionGate({
  default: 8,
  files: {
    // More than a common file (measured, ADR 0086).
    "src/server/query-cache.test.ts": 20,
    // Opens another database to simulate a second process (task 31).
    "src/server/query-cache-stale.test.ts": 20,
    "src/server/connection-delete.test.ts": 10,
    "src/server/query-slots.test.ts": 14,
    // Launches a child process (the command) that opens its own connection: it counts in its
    // reservation.
    "src/ops/reset-link.test.ts": 10,
    // Launches two child processes (two apps signing in at once), with up to two connections each:
    // they count in its reservation, besides the test pool (ADR 0112).
    "src/server/auth/session-cap-processes.test.ts": 12,
    // Opens a second group of four connections, like another instance of the app, for the sign-ins
    // that wait their turn: they count besides the test pool (ADR 0112).
    "src/server/auth/session-lifecycle.test.ts": 12,
    // Three real instances (Node processes) with a pool of 6 connections each, which do not count
    // in the test process but do here, besides those of the test (5): 23 and margin (task 24, ADR
    // 0114).
    "src/server/query-load.test.ts": 28,
    // Two more instances (two pools) besides the test database, competing for one cap.
    "src/server/query-slots-person.test.ts": 12,
    "src/server/query-slots-isolation.test.ts": 12,
  },
});

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  // The app compiles JSX with Next (jsx: preserve); the tests transform it here.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    // The connection reservation of each file (ADR 0086). The whole run shares one cap.
    ...gate,
    // The test gate brings its own setup; the real cost watch goes before. Vitest runs the setups'
    // afterAll in reverse and cuts at the first that throws: that way the watch's one runs last,
    // and even if it fails, the test gate has already released its reservation. The watch fails the
    // file that transforms with the app cost without being on its list (ADR 0207).
    setupFiles: ["./src/server/auth/testing/real-cost-watch.ts", ...gate.setupFiles],
    globalSetup: ["./src/server/testing/installed-parts.ts"],
    // The e2e/ walkthroughs are run by Playwright, not by Vitest.
    exclude: ["e2e/**", "node_modules/**"],
    // The connections of the whole run are bounded by the test gate (above, ADR 0086), not this.
    // The 4 threads bound the CPU work at once: 30 web files create their own test database, and
    // with more threads the timeouts get trampled.
    maxWorkers: 4,
    // Database tests each create a new database; with more threads the times get trampled.
    hookTimeout: 30_000,
  },
});
