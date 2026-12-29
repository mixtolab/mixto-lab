import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The connection reservation of each file (ADR 0086). The whole run shares a cap.
    ...connectionGate({
      default: 8,
      files: { "src/postgres.test.ts": 10 },
    }),
    // The connections of the whole run are bounded by the test gate (above, ADR 0086), not by this.
    // The 4 threads bound the CPU work at once: with more, the test timeouts run out sooner.
    maxWorkers: 4,
    // Tests with a database create a new database per file and load it with the suite's data.
    hookTimeout: 30_000,
  },
});
