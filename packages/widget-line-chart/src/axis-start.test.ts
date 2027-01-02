import type { WidgetResult } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { movesFromZero } from "./axis-start";
import { linePlan } from "./component";
import { readOptions } from "./options";

/** One value per day; `before`, what each one is compared with. */
const daily = (values: readonly (number | string | null)[], next: readonly unknown[] = []) =>
  ({
    columns: [
      { name: "day", type: "date", role: "dimension" },
      { name: "value", type: "decimal", role: "measure" },
      { name: "next", type: "decimal", role: "measure" },
    ],
    rows: values.map((value, i) => [`2026-10-0${i + 1}`, value, next[i] ?? null]),
    slots: { axis: ["day"], values: ["value"], ...(next.length > 0 && { projection: ["next"] }) },
    restRow: null,
    rowsBeforeLimit: values.length,
    truncated: false,
  }) as unknown as WidgetResult;

const drawn = (main: WidgetResult, options: object = {}) => {
  const { fromZero, series } = linePlan(main, readOptions(options));
  return { fromZero, filled: series.some(({ area }) => area) };
};
const FAR = { fromZero: true, filled: true };
const CLOSE = { fromZero: false, filled: false };

describe("where the value axis starts (ADR 0339)", () => {
  it("is zero when what moves is seen from there, and close to the values when it is not", () => {
    expect(drawn(daily([76, 180, 268]))).toEqual(FAR);
    // A line at three quarters of the plot over a fill that says nothing.
    expect(drawn(daily([8749, 8650, 9300]))).toEqual(CLOSE);
    expect(drawn(daily(["63.9", "64.5", "62.1"]))).toEqual(CLOSE);
    expect(drawn(daily([-70, -71, -69]))).toEqual(CLOSE);
  });

  it("is zero when nothing moves: close to them there is only a line in an empty plot", () => {
    expect(drawn(daily([48, 48, 48]))).toEqual(FAR);
    expect(drawn(daily([48]))).toEqual(FAR);
    expect(drawn(daily(["-70", "-70"]))).toEqual(FAR);
    expect(drawn(daily([48, null, 48], [null, 48, 48]))).toEqual(FAR);
    // Two that never change, each at its height, are told apart from close.
    expect(drawn(daily([48, 48], [44, 44]))).toEqual(CLOSE);
    // It is still of whoever builds the page.
    expect(drawn(daily([48, 48]), { axisStart: "values" })).toEqual(CLOSE);
  });

  it("is zero when the values are around it, or there are none", () => {
    expect(movesFromZero([-0.2, 34.6])).toBe(true);
    expect(movesFromZero([0, 0])).toBe(true);
    expect(movesFromZero([])).toBe(true);
    expect(drawn(daily([null, null]))).toEqual(FAR);
  });

  it("looks at everything that is drawn, also at what is still to come", () => {
    expect(drawn(daily([90, 91, null], [null, 91, 20]))).toEqual(FAR);
  });

  it("does not fill under several lines on its own: their fills would mix (ADR 0424)", () => {
    const one = daily([76, 180, 268], [20, 30, 40]);
    const two = { ...one, slots: { axis: ["day"], values: ["value", "next"] } };
    expect(drawn(two)).toEqual({ fromZero: true, filled: false });
    expect(drawn(two, { area: "filled" })).toEqual(FAR);
    // A goal is not another line of data.
    expect(drawn(two, { styles: ["solid", "target"] })).toEqual(FAR);
  });

  it("is what whoever builds the page says, and so is the fill", () => {
    const flat = daily([8749, 8650, 9300]);
    expect(drawn(flat, { axisStart: "zero" })).toEqual(FAR);
    expect(drawn(flat, { area: "filled" })).toEqual({ fromZero: false, filled: true });
    expect(drawn(flat, { area: "stacked" })).toEqual(FAR);
    const wide = daily([76, 180, 268]);
    expect(drawn(wide, { axisStart: "values" })).toEqual(CLOSE);
    expect(drawn(wide, { area: "none" })).toEqual({ fromZero: true, filled: false });
    // A fill over a minimum someone wrote would say an amount that is not there.
    expect(drawn(wide, { axisMin: 50 }).filled).toBe(false);
    expect(drawn(wide, { axisMin: 0 }).filled).toBe(true);
  });
});
