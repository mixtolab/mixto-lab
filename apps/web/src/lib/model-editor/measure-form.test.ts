import type { DataModel } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { emptyMeasureForm, startedMeasureForm } from "./measure-form";

const MODEL = { tables: { riegos: { datasetId: "d1" } } } as unknown as DataModel;

describe("the form of a new measure", () => {
  it("starts with what was said of it in another place, and the rest as always", () => {
    const empty = emptyMeasureForm(MODEL, "CLP");
    expect(startedMeasureForm(MODEL, "CLP", undefined)).toEqual(empty);
    const started = { name: "Agua por planta", formula: "SUM([agua]) / SUM([plantas])" };
    expect(startedMeasureForm(MODEL, "CLP", { ...started, percent: false })).toEqual({
      ...empty,
      label: started.name,
      mode: "formula",
      formula: started.formula,
    });
    expect(startedMeasureForm(MODEL, "CLP", { ...started, percent: true }).format).toBe("percent");
  });
});
