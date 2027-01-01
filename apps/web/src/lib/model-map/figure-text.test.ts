import { describe, expect, it } from "vitest";
import { type AnswerColumn, figureText, numberIn } from "./figure-text";

const ENVIRONMENT = { locale: "es-CL", timeZone: "UTC", currency: "CLP" };
const column = (part: Partial<AnswerColumn>): AnswerColumn => ({
  name: "a",
  role: null,
  type: "decimal",
  label: undefined,
  format: "number",
  currency: null,
  decimals: 1,
  unit: null,
  ...part,
});

describe("figureText", () => {
  it("writes the unit of the column once", () => {
    expect(figureText(ENVIRONMENT, column({ unit: "mm" }), 1234.56)).toBe("1.234,6\u00a0mm");
  });
  it("writes a share and an amount in its currency", () => {
    expect(figureText(ENVIRONMENT, column({ format: "percent", decimals: 0 }), 0.19)).toMatch(
      /^19\s?%$/,
    );
    expect(
      figureText(ENVIRONMENT, column({ format: "currency", currency: "USD", decimals: null }), 5),
    ).toContain("5");
  });
  it("leaves a text as it comes, and says when there is nothing", () => {
    expect(figureText(ENVIRONMENT, column({ type: "text", format: null }), "Costa")).toBe("Costa");
    expect(figureText(ENVIRONMENT, column({}), null)).toBeNull();
    expect(figureText(ENVIRONMENT, undefined, 3)).toBeNull();
  });
});

describe("numberIn", () => {
  it("takes what is not a number as nothing", () => {
    expect([numberIn("12"), numberIn(null), numberIn("x")]).toEqual([12, 0, 0]);
  });
});
