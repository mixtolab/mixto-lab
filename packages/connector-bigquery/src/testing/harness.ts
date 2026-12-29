/**
 * How the warehouse connector is tested with the conformance suite: against a fake source that
 * speaks the same protocol, inside the process and with made-up data. There is no real credential;
 * the keys are generated on each run.
 *
 *   pnpm conformance packages/connector-bigquery/src/testing/harness.ts#bigQueryHarness
 */
import type {
  ConformanceFixture,
  ConformanceHarness,
  ConformanceSource,
} from "@mixto/connectors/conformance";
import { createBigQueryConnector } from "../connector";
import { HOSTILE_NAMES_REASON, type SimulationOptions, startSimulation } from "./simulation";

export function bigQueryHarness(options: SimulationOptions = {}): ConformanceHarness {
  return {
    connector: createBigQueryConnector(),
    async start(fixture: ConformanceFixture): Promise<ConformanceSource> {
      const simulation = await startSimulation(fixture, options);
      return {
        network: simulation.network,
        config: simulation.config,
        wrongCredential: simulation.wrongCredential,
        unreachable: simulation.unreachable,
        noReadPermission: simulation.noReadPermission,
        writer: simulation.writer,
        partialWriter: simulation.partialWriter,
        path: (key) => simulation.pathOf(key),
        hostileNamesUnsupported: HOSTILE_NAMES_REASON,
        // A job that keeps running ten seconds: it is cut at 300 ms.
        slow: { sql: simulation.slowSql },
        // How many jobs are still running in the fake source.
        activeWork: async () => simulation.source.running(),
        stop: () => simulation.stop(),
      };
    },
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}
