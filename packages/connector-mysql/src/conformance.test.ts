/**
 * La condición de la tarea: el conector pasa la suite de conformidad contra un MySQL y un MariaDB
 * de verdad (`TEST_MYSQL_URL`, `TEST_MARIADB_URL`).
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { expect, it } from "vitest";
import { mariadbHarness, mysqlHarness } from "./testing";

const SERVERS = [
  ["mysql", "TEST_MYSQL_URL", mysqlHarness],
  ["mariadb", "TEST_MARIADB_URL", mariadbHarness],
] as const;

for (const [service, variable, harness] of SERVERS) {
  serviceSuite(service, [variable], `suite de conformidad contra ${service}`, () => {
    it("pasa todas las comprobaciones que le tocan", { timeout: 120_000 }, async () => {
      const report = await runConformance(harness());
      expect(failedChecks(report), formatReport(report)).toEqual([]);
      // Solo se salta lo que no le toca: no lee recursos y no declara estimar, trabajos que se
      // recogen después ni, en MariaDB, las fórmulas (ADR 0266).
      const skipped = report.checks.filter((check) => check.status === "skipped");
      expect(skipped.map((check) => check.id)).toEqual([
        "read_options",
        ...(service === "mariadb" ? ["formulas"] : []),
        "estimate",
        "async_jobs",
      ]);
      expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(
        service === "mariadb" ? 24 : 25,
      );
    });
  });
}
