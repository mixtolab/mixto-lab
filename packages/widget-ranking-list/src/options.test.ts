import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, MAX_LIMIT, MIN_LIMIT, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;

describe("las opciones de la lista de ranking", () => {
  it("la lectura del navegador da lo mismo que el esquema, con sus valores de fábrica", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { limit: MIN_LIMIT, showPosition: false, showBar: false, showChange: false },
      { limit: MAX_LIMIT, format: "currency", decimals: 0, abbreviate: "never" },
      { goodWhen: "down", accent: "chart4" },
      { look: "compact", signed: true, detailFormat: "percent", detailDecimals: 1 },
      { look: "lines", order: "lowest", barPlace: "beside", strongBars: "all", rowHeight: "tight" },
      { showSummary: false, showHalf: false, showMoved: false, showBase: false, showCard: false },
      { differences: "both", changeDecimals: 2, comparedName: "Plan", goodWhen: "up" },
      { showPeriods: false, judgeOpenPeriod: true },
      { names: [{ value: "Centro" }, { value: "Norte", icon: "mountain", accent: "chart4" }] },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("lo que no es de la lista cae al valor de fábrica y el esquema lo rechaza", () => {
    expect(
      readOptions({ limit: 2.5, showBar: "no", goodWhen: "sideways", accent: "#ff0000" }),
    ).toEqual(DEFAULT_OPTIONS);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    expect(
      readOptions({ look: "tiny", names: [{ icon: "sun" }, "x"], detailFormat: "bytes" }),
    ).toEqual(DEFAULT_OPTIONS);
    for (const [key, wrong, factory] of [
      ["order", "random", "highest"],
      ["barPlace", 3, "auto"],
      ["strongBars", null, "main"],
      ["rowHeight", "huge", "normal"],
      ["showHalf", 1, true],
    ] as const) {
      expect(readOptions({ [key]: wrong })[key], key).toBe(factory);
      expect(schema?.safeParse({ [key]: wrong }).success, key).toBe(false);
    }
    expect(schema?.safeParse({ names: [{ value: "a", icon: "rocket" }] }).success).toBe(false);
    for (const limit of [MIN_LIMIT - 1, MAX_LIMIT + 1, 2.5, "10"]) {
      expect(readOptions({ limit }).limit).toBe(DEFAULT_OPTIONS.limit);
      expect(schema?.safeParse({ limit }).success).toBe(false);
    }
    expect(schema?.safeParse({ accent: "#ff0000" }).success).toBe(false);
    expect(schema?.safeParse({ color: "red" }).success).toBe(false);
  });
});
