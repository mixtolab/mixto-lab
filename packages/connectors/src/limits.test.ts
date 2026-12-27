import { isAppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  assertExecutionLimits,
  assertMaxResources,
  EXECUTION_LIMIT_KEYS,
  parseExecutionLimits,
} from "./limits";

const where = { connector: "ejemplo", method: "read" };

describe("los límites de una ejecución", () => {
  it("son cuatro, y solo `maxBytesRead` puede faltar", () => {
    expect(EXECUTION_LIMIT_KEYS).toEqual(["maxRows", "maxBatchRows", "timeoutMs", "maxBytesRead"]);
    expect(parseExecutionLimits({ maxRows: 1, maxBatchRows: 1, timeoutMs: 1 })).toEqual({
      ok: true,
      limits: { maxRows: 1, maxBatchRows: 1, timeoutMs: 1 },
    });
  });

  it("un número finito y mayor que 0 vale, también con fracción o muy grande", () => {
    const given = {
      maxRows: 0.5,
      maxBatchRows: Number.MAX_VALUE,
      timeoutMs: 1e-9,
      maxBytesRead: 7,
    };
    const result = parseExecutionLimits(given);
    expect(result).toEqual({ ok: true, limits: given });
  });

  it("devuelve una copia congelada, sin lo que no es un límite del contrato", () => {
    const given = { maxRows: 1, maxBatchRows: 2, timeoutMs: 3, maxResultBytes: 4 };
    const result = parseExecutionLimits(given);
    if (!result.ok) throw new Error("tenía que valer");
    expect(result.limits).not.toBe(given);
    expect(Object.isFrozen(result.limits)).toBe(true);
    expect(result.limits).toEqual({ maxRows: 1, maxBatchRows: 2, timeoutMs: 3 });
  });

  it("dice cada problema, en el orden de los límites", () => {
    const result = parseExecutionLimits({
      maxRows: Number.NaN,
      timeoutMs: Number.POSITIVE_INFINITY,
      maxBytesRead: 0,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map(({ limit, problem }) => [limit, problem])).toEqual([
      ["maxRows", "nan"],
      ["maxBatchRows", "missing"],
      ["timeoutMs", "infinite"],
      ["maxBytesRead", "not_positive"],
    ]);
  });

  it("`assertExecutionLimits` lanza un error interno que nombra el método y el conector", () => {
    let thrown: unknown;
    try {
      assertExecutionLimits({ maxRows: -1, maxBatchRows: 1, timeoutMs: 1 }, where);
    } catch (error) {
      thrown = error;
    }
    expect(isAppError(thrown)).toBe(true);
    expect(thrown).toMatchObject({
      code: "internal",
      message:
        'Invalid limits for "read" of connector "ejemplo": maxRows is -1. Every limit must be a finite number above 0',
      details: {
        reason: "invalid_limits",
        connector: "ejemplo",
        method: "read",
        problems: [{ limit: "maxRows", problem: "not_positive" }],
      },
    });
  });

  it("`assertMaxResources` sigue la misma regla y devuelve el número", () => {
    expect(assertMaxResources({ maxResources: 20 }, where)).toBe(20);
    expect(() => assertMaxResources({ maxResources: Number.NaN }, where)).toThrow(
      "maxResources is NaN",
    );
    expect(() => assertMaxResources({ maxResources: "20" }, where)).toThrow(
      "maxResources is a string, not a number",
    );
    expect(() => assertMaxResources(null, where)).toThrow("maxResources is missing");
  });
});
