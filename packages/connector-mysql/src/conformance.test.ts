/**
 * The task condition: the connector passes the conformance suite against a real MySQL and MariaDB
 * (`TEST_MYSQL_URL`, `TEST_MARIADB_URL`).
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
      // Only what does not apply to it is skipped: it reads no resources and declares no estimating
      // or jobs collected later.
      const skipped = report.checks.filter((check) => check.status === "skipped");
      expect(skipped.map((check) => check.id)).toEqual(["read_options", "estimate", "async_jobs"]);
      expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(25);
    });
  });
}
