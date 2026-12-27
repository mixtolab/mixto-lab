/**
 * La condición de la tarea 17 en el lado del conector: el conector de archivos pasa la suite de
 * conformidad. No tiene credencial ni sale a la red, así que la suite salta lo que no le aplica y
 * lo dice en el informe.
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
        // Sin catálogo, el arnés entrega la lectura que tiene que fallar (`missingRead`).
        "error_classes",
        "error_messages",
        "abort",
        "requirements",
      ]);
    },
    120_000,
  );
});
