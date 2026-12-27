/**
 * La condición de un conector nuevo: pasa la suite de conformidad. Si esta prueba falla, el
 * informe dice cuál comprobación y por qué.
 *
 * Pasar no basta si casi todo se saltó, así que además se exige que pasen las comprobaciones que
 * tu manifiesto hace obligatorias (`testing/required-checks.ts`). La lista sale del manifiesto y no
 * se escribe a mano: sirve igual a una fuente `sql`, `tabular` o `api`, con o sin credencial y con
 * o sin red, y no hay que tocarla al cambiar de familia. Solo se acepta que se salten tres, cada
 * una con su razón: `no_read_permission` (la fuente no tiene permisos), `identifier_names` (no
 * admite nombres con comillas, `hostileNamesUnsupported`) y `single_statement` (el dialecto
 * declara que dos sentencias se separan sin punto y coma).
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { onlineSpreadsheetHarness } from "./testing";
import { missingChecks } from "./testing/required-checks";

describe("suite de conformidad", () => {
  it("el conector pasa todas las comprobaciones que le tocan", async () => {
    const harness = onlineSpreadsheetHarness();
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(missingChecks(harness.connector.manifest, report), formatReport(report)).toEqual([]);
  }, 120_000);
});
