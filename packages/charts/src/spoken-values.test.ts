/** The two stages of the summary leave the data of each series as they were. */
import { describe, expect, it } from "vitest";
import { restoreSpokenValues, type SpokenModels, writeSpokenValues } from "./spoken-values";
import { SPOKEN, type Spoken } from "./value-format";

class Data {
  getValues(): unknown {
    return [1];
  }
  getName(): string {
    return "crudo";
  }
  getRawIndex(index: number): number {
    return index;
  }
}

describe("el resumen para lector de pantalla", () => {
  it("escribe los valores solo entre la etapa de antes y la de después", () => {
    const data = new Data();
    const spoken: Spoken = { values: (value) => [`escrito ${value}`], name: (n) => `escrito ${n}` };
    const series = {
      get: (key: string) => (key === SPOKEN ? spoken : undefined),
      getData: () => data,
      getRawValue: () => 7,
      formatTooltip: () => null,
    };
    const models: SpokenModels = { eachSeries: (each) => each(series, 0), getSeriesCount: () => 1 };
    writeSpokenValues(models);
    expect([data.getValues(), data.getName()]).toEqual([["escrito 7"], "escrito crudo"]);
    restoreSpokenValues(models);
    expect([data.getValues(), data.getName()]).toEqual([[1], "crudo"]);
    expect(Object.keys(data)).toEqual([]);
  });
});
