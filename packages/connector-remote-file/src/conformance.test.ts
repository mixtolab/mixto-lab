/**
 * The condition of a new connector: it passes the conformance suite. If this test fails, the report
 * says which check and why.
 *
 * Passing is not enough if almost everything was skipped, so it is also required that the checks
 * your manifest makes mandatory pass (`testing/required-checks.ts`). The list comes from the
 * manifest and is not written by hand: it serves equally a `sql`, `tabular` or `api` source, with
 * or without a credential and with or without network, and there is no need to touch it on changing
 * family. Only three are accepted as skipped, each with its reason: `no_read_permission` (the
 * source has no permissions), `identifier_names` (it does not admit names with quotes,
 * `hostileNamesUnsupported`) and `single_statement` (the dialect declares that two statements are
 * separated without a semicolon).
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { driveHarness, linkHarness, remoteFileHarness } from "./testing";
import { missingChecks } from "./testing/required-checks";

// One run per provider: each has its simulated source and its way of identifying itself.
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
