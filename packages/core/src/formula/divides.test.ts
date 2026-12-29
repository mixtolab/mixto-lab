import { describe, expect, it } from "vitest";
import { formulaDivides } from "./divides";
import { parseFormula } from "./text";

/** «cociente» is the only measure that already comes from a division. */
function divides(text: string): boolean {
  const parsed = parseFormula(text, {
    kind: "dataset",
    isMeasure: (name) => name === "cociente" || name === "suma",
  });
  if (!parsed.ok) throw new Error(`${text}: ${parsed.problem.reason}`);
  return formulaDivides(parsed.formula, (name) => name === "cociente");
}

describe("la cifra que sale de una división", () => {
  it.each([
    "[suma] / 3",
    "1 + SUM([monto]) / 3",
    "AVERAGE([monto])",
    "[cociente] * 2",
    "IF([suma] > 0, [cociente], 0)",
    "TOTAL([suma] / 3)",
  ])("%s la trae", (text) => {
    expect(divides(text)).toBe(true);
  });

  it.each([
    "[suma] * 2",
    "SUM([monto]) - SUM([costo])",
    // Whoever rounds already chose the decimals.
    "ROUND([cociente] / 3, 1)",
    // Counting or comparing does not drag along those of what it reads.
    "COUNT([monto])",
    "IF([cociente] > 1, [suma], 0)",
  ])("%s no la trae", (text) => {
    expect(divides(text)).toBe(false);
  });
});
