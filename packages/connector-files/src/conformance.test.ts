/**
 * The condition of task 17 on the connector side: the file connector passes the conformance suite.
 * It has no credential and does not go out to the network, so the suite skips what does not apply
 * to it and says so in the report.
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { filesHarness } from "./testing";

describe("suite de conformidad", () => {
  it.each(["csv", "json"] as const)(
    "el conector de archivos pasa todas las comprobaciones que le tocan, con %s",
    async (format) => {
      const report = await runConformance(filesHarness(format));
      expect(failedChecks(report), formatReport(report)).toEqual([]);

      const skipped = report.checks.filter((check) => check.status === "skipped");
      expect(skipped.map((check) => check.id)).toEqual([
        "wrong_credential",
        "unreachable",
        "no_read_permission",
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
        "secrets",
      ]);
      const passed = report.checks.filter((check) => check.status === "passed").map((c) => c.id);
      expect(passed).toEqual([
        "manifest",
        "settings_versions",
        "connection_test",
        "session_methods",
        "types",
        "batches",
        "row_limit",
        "limits",
        "read_options",
        // Without a catalog, the harness delivers the read that has to fail (`missingRead`).
        "error_classes",
        "error_messages",
        "abort",
        "requirements",
      ]);
    },
    120_000,
  );
});
