/**
 * A time axis draws an instant of the years 0001 to 0099 in its year. The library builds its dates
 * with `Date.UTC` and `new Date(year, …)`, which read those years as 1901 to 1999 (ADR 0344).
 */
import { chartTheme, createFormatter, factoryTheme } from "@mixto/core";
import { parseDate } from "echarts/lib/util/number.js";
import { describe, expect, it } from "vitest";
import { openChart } from "./chart";
import { SVG_SURFACE } from "./testing/draw";

const theme = chartTheme(factoryTheme, "light");

interface Drawn {
  getComponent(type: string, index: number): { axis: { scale: { getExtent(): number[] } } };
  getSeriesByIndex(index: number): {
    getData(): { count(): number; get(dimension: string, index: number): number };
  };
}

function drawn(instants: readonly string[], timeZone: string | undefined) {
  const { chart, handle } = openChart(
    null,
    {
      theme,
      option: {
        xAxis: { type: "time" },
        yAxis: { type: "value" },
        series: [{ type: "line", data: instants.map((instant, at) => [instant, at]) }],
      },
      values: {
        format: createFormatter({ locale: "es", timeZone }),
        reasonText: (reason: string) => reason,
        weekStart: 1,
      },
      language: "es",
      motion: false,
    },
    SVG_SURFACE,
  );
  const model = (chart as unknown as { getModel(): Drawn }).getModel();
  const data = model.getSeriesByIndex(0).getData();
  const points = Array.from({ length: data.count() }, (_, at) => data.get("x", at));
  const extent = model.getComponent("xAxis", 0).axis.scale.getExtent();
  handle.dispose();
  return { points, extent };
}

const times = (instants: readonly string[]) => instants.map((instant) => Date.parse(instant));

describe("a time axis with years under 100", () => {
  const cases: Array<[string, string[]]> = [
    ["the first year", ["0001-02-01T00:00Z", "0001-03-01T00:00Z"]],
    ["a leap day", ["0004-02-29T12:30Z", "0004-03-01T00:00Z"]],
    ["across year 100", ["0099-12-31T23:59:59.999Z", "0100-01-01T00:00Z"]],
    ["from year 1 to year 9999", ["0001-01-05T00:00Z", "9999-12-01T00:00Z"]],
    ["one point", ["0050-06-15T00:00Z"]],
  ];
  for (const [name, instants] of cases) {
    for (const timeZone of ["Asia/Kolkata", undefined]) {
      it(`${name}, ${timeZone ?? "without a zone"}`, () => {
        const { points, extent } = drawn(instants, timeZone);
        expect(points).toEqual(times(instants));
        // With one point the axis leaves room on both sides of it.
        expect(extent[0]).toBeLessThanOrEqual(Math.min(...times(instants)));
        expect(extent[1]).toBeGreaterThanOrEqual(Math.max(...times(instants)));
      });
    }
  }

  it("a text with an offset or without a zone keeps its year", () => {
    // The layer does not let these reach a time axis; the library reads them elsewhere.
    expect(parseDate("0050-01-01T00:30:00+05:00").toISOString()).toBe("0049-12-31T19:30:00.000Z");
    const local = parseDate("0050-03-02 10:00");
    expect([local.getFullYear(), local.getMonth(), local.getDate(), local.getHours()]).toEqual([
      50, 2, 2, 10,
    ]);
    expect(parseDate("0099").getFullYear()).toBe(99);
    // Nothing to read, nothing drawn.
    expect(drawn([], "UTC").points).toEqual([]);
  });
});
