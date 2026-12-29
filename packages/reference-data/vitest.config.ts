import { connectionGate } from "@mixto/db/testing-gate";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The connection reservation of each file (ADR 0086). The whole run shares a cap.
    ...connectionGate({ default: 6 }),
    // The load creates a database per file and fills it.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
