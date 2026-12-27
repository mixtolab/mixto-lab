/**
 * La condición de la tarea: el conector de la bodega pasa la suite de conformidad contra una
 * fuente de mentira que habla su mismo protocolo. No hay credencial real: las llaves se generan
 * en cada corrida y los datos son inventados.
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { bigQueryHarness } from "./testing";

describe("suite de conformidad", () => {
  it("el conector de la bodega pasa todas las comprobaciones que le tocan", async () => {
    const report = await runConformance(bigQueryHarness());
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    const skipped = report.checks.filter((check) => check.status === "skipped");
    // No declara fórmulas: sus plantillas hay que probarlas contra una bodega de verdad (ADR 0228).
    // Se saltan las opciones de lectura, que un conector sql no tiene, y los nombres raros, que
    // la fuente no admite (con su razón a la vista). La sesión de solo lectura ya no: desde el
    // ADR 0066 la capacidad admite que la fuente clasifique cada sentencia, y el conector la
    // declara.
    expect(
      skipped.map((check) => check.id),
      formatReport(report),
    ).toEqual(["read_options", "formulas", "identifier_names"]);
    expect(report.checks.filter((check) => check.status === "passed")).toHaveLength(25);
  }, 180_000);
});
