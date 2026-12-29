import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The connection reservation of each file (ADR 0086). The whole run shares a cap.
    ...connectionGate({
      default: 8,
      files: {
        // The test gate tests open the connections of pretend reservations (of another key
        // namespace) and up to ten attempts at once: those do not go through the file's count and
        // are covered by this reservation.
        "src/test-gate.test.ts": 16,
        // These launch child processes that connect on their own, outside the count of the test
        // process (migrating with a single pool, and two copies of `createTestDatabase`): their
        // reservation is the one that covers what they open (ADR 0086, "What the gate
        // does not see").
        "src/migrate.test.ts": 10,
        "src/test-database-cleanup.test.ts": 16,
      },
    }),
    // The connections of the whole run are bounded by the test gate (above, ADR 0086), not by this.
    // The 4 threads bound the CPU work at once: with more, the test timeouts run out sooner.
    maxWorkers: 4,
    // Tests with a database create a new database per file and apply the migrations to it; with the
    // machine loaded, creating and deleting it goes past the 10 s Vitest comes with.
    hookTimeout: 30_000,
  },
});
