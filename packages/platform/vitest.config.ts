import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The connection reservation of each file (ADR 0086). The whole run shares a cap.
    ...connectionGate({
      default: 8,
      files: {
        // These files open more than an ordinary file (measured, ADR 0086): they keep several
        // stores open until the end, or several worker threads at once.
        "src/materialization/legacy.test.ts": 40,
        "src/jobs/jobs.test.ts": 20,
        // It launches two child processes of up to two connections each (two instances cleaning at
        // once): they count in its reservation, besides the test pool (ADR 0116).
        "src/jobs/query-run-prune.test.ts": 12,
        "src/materialization/postgres.test.ts": 18,
        "src/materialization/service.test.ts": 10,
        "src/result-cache/result-cache.test.ts": 12,
      },
    }),
    // The connections of the whole run are bounded by the test gate (above, ADR 0086), not by this.
    // The 4 threads bound the CPU work at once: with more, the test timeouts run out sooner.
    maxWorkers: 4,
    // Tests with a database create a new database per file and apply the migrations to it.
    hookTimeout: 30_000,
  },
});
