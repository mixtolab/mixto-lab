/**
 * La condición de la tarea: el conector de Postgres pasa la suite de conformidad contra un
 * Postgres de verdad. Necesita TEST_DATABASE_URL, como las demás pruebas con base.
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { postgresHarness } from "./testing";

describe("suite de conformidad", () => {
  it("el conector de Postgres pasa todas las comprobaciones que le tocan", async () => {
    const report = await runConformance(postgresHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    // Solo se salta lo que no le toca: no lee recursos (no tiene opciones de lectura) y no
    // declara los trabajos que se recogen después.
    const skipped = report.checks.filter((check) => check.status === "skipped");
    expect(skipped.map((check) => check.id)).toEqual(["read_options", "async_jobs"]);
    expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(26);
  }, 120_000);
});
