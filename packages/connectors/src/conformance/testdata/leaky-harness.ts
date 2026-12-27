/**
 * Un arnés para probar el comando: su conector pasa, pero deja un temporizador vivo en cada
 * sesión, como una conexión que nadie cerró. El comando tiene que terminar igual.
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
