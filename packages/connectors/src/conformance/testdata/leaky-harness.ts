/**
 * A harness to test the command: its connector passes, but leaves a live timer in each session,
 * like a connection nobody closed. The command has to finish just the same.
 */
import type { AnyConnector } from "../../connector";
import { createMemorySqlConnector, MEMORY_SQL_STORED_V1, memoryHarness } from "../../testing";
import type { ConformanceHarness } from "../harness";

export default function leakyHarness(): ConformanceHarness {
  return memoryHarness({
    storedExamples: { 1: MEMORY_SQL_STORED_V1 },
    connector: (sources) => {
      const base: AnyConnector = createMemorySqlConnector(sources);
      return {
        manifest: base.manifest,
        upgrades: base.upgrades,
        test: (config, context) => base.test(config, context),
        open: (config, context) => {
          setInterval(() => undefined, 60_000);
          return base.open(config, context);
        },
      };
    },
  });
}
