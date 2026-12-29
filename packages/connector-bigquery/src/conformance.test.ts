/**
 * The task condition: the warehouse connector passes the conformance suite against a fake source
 * that speaks its same protocol. There is no real credential: the keys are generated on each run
 * and the data is made up.
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { bigQueryHarness } from "./testing";

describe("suite de conformidad", () => {
  it("el conector de la bodega pasa todas las comprobaciones que le tocan", async () => {
    const report = await runConformance(bigQueryHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    const skipped = report.checks.filter((check) => check.status === "skipped");
    // It does not declare formulas: its templates have to be tested against a real warehouse (ADR
    // 0228). The read options, which a sql connector does not have, and the odd names, which the
    // source does not admit (with its reason in view), are skipped. The read-only session no
    // longer: since ADR 0066 the capability admits that the source classifies each statement, and
    // the connector declares it.
    expect(
      skipped.map((check) => check.id),
      formatReport(report),
    ).toEqual(["read_options", "formulas", "identifier_names"]);
    expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(25);
  }, 180_000);
});
