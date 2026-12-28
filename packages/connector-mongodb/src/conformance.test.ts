/**
 * La condición de un conector nuevo: pasa la suite de conformidad contra un MongoDB de verdad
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
    // Solo se salta lo que no le toca: no recibe consultas, y no declara catálogo, estimar, trabajos
    // que se recogen después ni una sesión de solo lectura propia de la fuente.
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
