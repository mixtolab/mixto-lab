/**
 * The condition of a new connector: it passes the conformance suite against a real MongoDB
 * (`TEST_MONGODB_URL`).
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { expect, it } from "vitest";
import { mongodbHarness } from "./testing";
import { MONGODB_URL_VARIABLE } from "./testing/database";

serviceSuite("mongodb", [MONGODB_URL_VARIABLE], "suite de conformidad", () => {
  it("pasa todas las comprobaciones que le tocan", { timeout: 120_000 }, async () => {
    const report = await runConformance(mongodbHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    // Only what does not apply to it is skipped: it receives no queries, and declares no catalog,
    // estimating, jobs collected later or a read-only session of the source's own.
    const skipped = report.checks.filter((check) => check.status === "skipped");
    expect(skipped.map((check) => check.id)).toEqual([
      "catalog",
      "parameters",
      "parameter_types",
      "formulas",
      "malicious_values",
      "string_escape",
      "identifier_names",
      "single_statement",
      "estimate",
      "async_jobs",
      "read_only_session",
    ]);
    expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(17);
  });
});
