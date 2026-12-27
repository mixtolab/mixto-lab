/** Todo problema que el modelo puede dar tiene su texto en los dos idiomas. */
import { STRUCTURE_PROBLEM_REASONS } from "@mixto/core";
import { DATA_MODEL_PROBLEM_REASONS } from "@mixto/core/data-model";
import { FORMULA_PROBLEM_REASONS } from "@mixto/core/formula";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";

const reasons = [
  ...STRUCTURE_PROBLEM_REASONS,
  ...DATA_MODEL_PROBLEM_REASONS,
  ...FORMULA_PROBLEM_REASONS,
];

describe("textos de los problemas de un modelo", () => {
  it.each([
    ["es", es],
    ["en", en],
  ])("%s los dice todos", (_locale, messages) => {
    const texts: Record<string, string> = messages.models.problem;
    expect(reasons.filter((reason) => !texts[reason])).toEqual([]);
  });
});
