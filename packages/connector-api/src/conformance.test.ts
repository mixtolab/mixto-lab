/**
 * The task condition: the API connector passes the conformance suite against a simulated web
 * service, with pagination and a request limit. The service is fake and listens on a port asked
 * from the system.
 */
import { failedChecks, formatReport, runConformance } from "@mixto/connectors/conformance";
import { describe, expect, it } from "vitest";
import { apiHarness, type SimulatedService } from "./testing";

describe("suite de conformidad", () => {
  it("el conector de API pasa todas las comprobaciones que le tocan", async () => {
    let served: SimulatedService | undefined;
    const report = await runConformance(
      apiHarness((service) => {
        served = service;
      }),
    );
    expect(failedChecks(report), formatReport(report)).toEqual([]);

    // What the connector does not declare and what only holds for a source that runs queries is
    // skipped. The two of errors no longer: without a catalog, the harness delivers the read that
    // has to fail (`missingRead`, ADR 0066).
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
    const passed = report.checks.filter((check) => check.status === "passed").map((c) => c.id);
    expect(passed).toHaveLength(17);
    expect(passed).toEqual(
      expect.arrayContaining(["limits", "read_options", "error_classes", "error_messages"]),
    );

    // The suite went through pagination and the request limit for real.
    expect(served).toBeDefined();
    expect(served?.stats.pages ?? 0).toBeGreaterThanOrEqual(10);
    expect(served?.stats.throttled ?? 0).toBeGreaterThan(0);
    // It asked for following pages with the cursor the service gave, not the same one over and
    // over.
    const cursors = new Set(
      (served?.log ?? []).flatMap((request) => {
        const cursor = new URL(request.target, "http://x.invalid").searchParams.get("cursor");
        return request.target.startsWith("/largo") && cursor !== null ? [cursor] : [];
      }),
    );
    expect(cursors.size).toBeGreaterThanOrEqual(3);
    // The connector never asked for a write, not even to find out whether the credential writes.
    expect(served?.stats.writes).toBe(0);
    // All that was cut stopped working in the service.
    expect(served?.stats.inFlight).toBe(0);
  }, 120_000);
});
