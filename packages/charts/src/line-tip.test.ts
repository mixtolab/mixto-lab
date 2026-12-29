import { describe, expect, it } from "vitest";
import { heightAt, lineTips } from "./line-tip";

const POINTS = [10, 100, 20, 50, 30, Number.NaN, 40, 80, 50, 60];

describe("the tip of a line while it is drawn", () => {
  it("is on the line between two points", () => {
    expect(heightAt(POINTS, 10)).toBe(100);
    expect(heightAt(POINTS, 15)).toBe(75);
    expect(heightAt(POINTS, 45)).toBe(70);
  });
  it("is nowhere before the first point, after the last one or in a gap", () => {
    expect([5, 60, 25, 35].map((x) => heightAt(POINTS, x))).toEqual([null, null, null, null]);
  });
});

describe("which lines have one", () => {
  const series = (option: Record<string, unknown>, points = [0, 9, 10, 5]) => ({
    get: (key: string) => option[key],
    getBaseAxis: () => ({ dim: "x" }),
    coordinateSystem: { getArea: () => ({ x: 0, width: 12 }) },
    getData: () => ({
      count: () => points.length / 2,
      getLayout: () => points,
      getItemVisual: () => ({ fill: "main" }),
      eachItemGraphicEl: () => undefined,
    }),
  });
  const tipsOf = (...all: ReturnType<typeof series>[]) =>
    lineTips({ eachSeriesByType: (_type, each) => all.forEach(each) });

  it("the ones that keep a point at their end, in its color", () => {
    expect(tipsOf(series({ showSymbol: true }))).toEqual([
      {
        points: [0, 9, 10, 5],
        end: { x: 10, y: 5 },
        style: { fill: "main" },
        edge: { from: 0, to: 12 },
      },
    ]);
  });
  it("not the compared one, nor a curve or a step, whose height between points is another", () => {
    expect(
      tipsOf(
        series({ showSymbol: false }),
        series({ showSymbol: true, smooth: 0.4 }),
        series({ showSymbol: true, step: "end" }),
        series({ showSymbol: true }, [5, 5]),
      ),
    ).toEqual([]);
  });
});
