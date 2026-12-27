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
import { driveHarness, linkHarness, remoteFileHarness } from "./testing";
import { missingChecks } from "./testing/required-checks";

// Una corrida por proveedor: cada uno tiene su fuente simulada y su forma de identificarse.
describe("suite de conformidad", () => {
  it("con el almacén de objetos, pasa todas las comprobaciones que le tocan", async () => {
    const harness = remoteFileHarness();
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(missingChecks(harness.connector.manifest, report), formatReport(report)).toEqual([]);
  }, 120_000);

  it("con un enlace a una carpeta, pasa todas las comprobaciones que le tocan", async () => {
    const harness = linkHarness();
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(missingChecks(harness.connector.manifest, report), formatReport(report)).toEqual([]);
  }, 120_000);

  it("con una carpeta en la nube, pasa todas las comprobaciones que le tocan", async () => {
    const harness = driveHarness();
    const report = await runConformance(harness);
    expect(failedChecks(report), formatReport(report)).toEqual([]);
    expect(missingChecks(harness.connector.manifest, report), formatReport(report)).toEqual([]);
  }, 120_000);
});
