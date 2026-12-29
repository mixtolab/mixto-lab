/**
 * The task condition: the connector passes the conformance suite against a real SQL Server
 * (`TEST_SQLSERVER_URL`).
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { expect, it } from "vitest";
import { sqlServerHarness } from "./testing";

serviceSuite("sqlserver", ["TEST_SQLSERVER_URL"], "suite de conformidad contra SQL Server", () => {
  it("pasa todas las comprobaciones que le tocan", { timeout: 300_000 }, async () => {
    const report = await runConformance(sqlServerHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
  });
});
