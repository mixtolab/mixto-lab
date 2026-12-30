/** Why a comparison failed, as the page says it (ADR 0308): with a cause and its text in each language. */
import { AppError } from "@mixto/core";
import { comparisonProblem } from "@mixto/query";
import { COMPARISON_FAILURES } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { comparisonFailure } from "./comparison-failure";

describe("por qué no se pudo comparar", () => {
  it("cada causa tiene su texto en es y en", () => {
    for (const messages of [es, en]) {
      const texts = messages.widgets.shared.compareFailures;
      expect(Object.keys(texts).sort()).toEqual([...COMPARISON_FAILURES].sort());
      expect(new Set(Object.values(texts)).size).toBe(COMPARISON_FAILURES.length);
    }
  });

  it.each([
    [
      "las filas de un período pasan el tope",
      comparisonProblem("/a", "comparison_truncated"),
      "too_much_data",
    ],
    ["sin permiso sobre el calendario", comparisonProblem("/a", "calendar_forbidden"), "no_access"],
    ["una fecha que el calendario no trae", comparisonProblem("/a", "missing_date"), "calendar"],
    ["la regla se borró", comparisonProblem("/a", "rule_not_found"), "rule"],
    [
      "meses contra tantos días antes",
      comparisonProblem("/a", "date_stretches_not_aligned"),
      "dates",
    ],
    [
      "la fuente tampoco lo resume",
      new AppError("validation_failed", "x", {
        details: { reason: "shape_not_applicable", problem: "truncated_input" },
      }),
      "too_much_data",
    ],
    [
      "no cupo en memoria",
      new AppError("validation_failed", "x", {
        details: { reason: "shape_too_heavy", limit: "memory" },
      }),
      "too_much_data",
    ],
    [
      "se demoró de más",
      new AppError("validation_failed", "x", {
        details: { reason: "shape_too_heavy", limit: "time" },
      }),
      "busy",
    ],
    ["la fuente falló", new AppError("source_error", "x"), "source"],
    ["no quedaba lugar", new AppError("rate_limited", "x"), "busy"],
    ["una falla nuestra no inventa una causa", new AppError("internal", "x"), undefined],
    [
      "un motivo desconocido tampoco",
      new AppError("internal", "x", { details: { problems: [{ reason: "toString" }] } }),
      undefined,
    ],
  ] as const)("%s", (_, error, cause) => {
    expect(comparisonFailure(error)).toBe(cause);
  });
});
