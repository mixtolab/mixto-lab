/**
 * La condición de la tarea: el conector de API pasa la suite de conformidad contra un servicio web
 * simulado, con paginación y límite de peticiones. El servicio es de mentira y escucha en un
 * puerto que pide el sistema.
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

    // Se salta lo que el conector no declara y lo que solo vale para una fuente que ejecuta
    // consultas. Las dos de errores ya no: sin catálogo, el arnés entrega la lectura que tiene
    // que fallar (`missingRead`, ADR 0066).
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

    // La suite pasó por la paginación y por el límite de peticiones de verdad.
    expect(served).toBeDefined();
    expect(served?.stats.pages ?? 0).toBeGreaterThanOrEqual(10);
    expect(served?.stats.throttled ?? 0).toBeGreaterThan(0);
    // Pidió páginas siguientes con el cursor que dio el servicio, no la misma una y otra vez.
    const cursors = new Set(
      (served?.log ?? []).flatMap((request) => {
        const cursor = new URL(request.target, "http://x.invalid").searchParams.get("cursor");
        return request.target.startsWith("/largo") && cursor !== null ? [cursor] : [];
      }),
    );
    expect(cursors.size).toBeGreaterThanOrEqual(3);
    // El conector nunca pidió una escritura, ni siquiera para averiguar si la credencial escribe.
    expect(served?.stats.writes).toBe(0);
    // Todo lo que se cortó dejó de trabajar en el servicio.
    expect(served?.stats.inFlight).toBe(0);
  }, 120_000);
});
