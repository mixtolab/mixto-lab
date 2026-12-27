/**
 * Cómo se prueba el conector de la bodega con la suite de conformidad: contra una fuente de
 * mentira que habla el mismo protocolo, dentro del proceso y con datos inventados. No hay
 * credencial real; las llaves se generan en cada corrida.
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
        // Un trabajo que sigue corriendo diez segundos: se corta a los 300 ms.
        slow: { sql: simulation.slowSql },
        // Cuántos trabajos siguen corriendo en la fuente de mentira.
        activeWork: async () => simulation.source.running(),
        stop: () => simulation.stop(),
      };
    },
    abortWithinMs: 2000,
    checkTimeoutMs: 30_000,
  };
}
