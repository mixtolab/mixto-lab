/**
 * The task condition: the Postgres connector passes the conformance suite against a real Postgres.
 * It needs TEST_DATABASE_URL, like the other tests with a database.
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { postgresHarness } from "./testing";

describe("suite de conformidad", () => {
  it("el conector de Postgres pasa todas las comprobaciones que le tocan", async () => {
    const report = await runConformance(postgresHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    // Only what does not apply to it is skipped: it reads no resources (it has no read options) and
    // does not declare jobs collected later.
    const skipped = report.checks.filter((check) => check.status === "skipped");
    expect(skipped.map((check) => check.id)).toEqual(["read_options", "async_jobs"]);
    expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(26);
  }, 120_000);
});
