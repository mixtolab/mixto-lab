import { describe, expect, it } from "vitest";
import { categoryLabels } from "./category-labels";

const categories = (count: number) => ({
  series: [],
  xAxis: { type: "category", data: Array.from({ length: count }, (_, i) => `categoría ${i}`) },
  yAxis: { type: "value" },
});

/** Categories spread every `band` pixels, and 7 px per letter. */
const measures = (band: number) => ({
  positionOf: (index: number) => 40 + band * (index + 0.5),
  widthOf: (text: string) => text.length * 7,
});

const labelsOf = (option: Record<string, unknown>, band: number) =>
  categoryLabels(option, measures(band))?.xAxis.axisLabel;

const axisOf = (data: readonly unknown[], formatter?: (value: unknown, i: number) => string) => ({
  xAxis: { type: "category", data, ...(formatter ? { axisLabel: { formatter } } : {}) },
});

describe("los nombres del eje de categorías", () => {
  it("si enteros no se pisan, se escriben todos sin cortar", () => {
    const whole = { interval: 0, overflow: "none", width: null };
    expect(labelsOf(axisOf(["ene", "feb", "mar"]), 30)).toEqual(whole);
    // A long one next to short ones does not overlap: each pair is measured, not each name against
    // its stretch.
    expect(labelsOf(axisOf(["ene 2026", "feb", "mar"]), 50)).toEqual(whole);
  });

  it("si se pisan y hay sitio, cada uno usa a lo más su tramo", () => {
    expect(labelsOf(categories(6), 74.6)).toEqual({ interval: 0, overflow: "truncate", width: 70 });
  });

  it("without room for each, one out of every few is written, cut to the room of those few", () => {
    // The library measured the whole names and, on a phone, could leave the axis without any.
    expect(labelsOf(categories(12), 20)).toEqual({ interval: 2, overflow: "truncate", width: 56 });
    expect(labelsOf(categories(40), 10)).toEqual({ interval: 4, overflow: "truncate", width: 46 });
  });

  it("sin sitio decide la librería", () => {
    const months = axisOf(["ene", "feb", "mar", "abr"]);
    expect(labelsOf(months, 15)).toEqual({
      interval: "auto",
      overflow: "none",
      width: null,
    });
  });

  it("una fecha no se corta: decide la librería", () => {
    const written = axisOf(["2026-01-01", "2026-02-01"], () => "enero de 2026");
    expect(labelsOf(written, 60)).toEqual({ interval: "auto", overflow: "none", width: null });
  });

  it("mide lo que se escribe, no el dato", () => {
    const written = axisOf([1_000_000, 2_000_000], () => "1 M");
    expect(labelsOf(written, 30)?.interval).toBe(0);
  });

  it("no toca un eje de tiempo, uno acostado, uno con demasiados nombres ni un lienzo sin medir", () => {
    const none = (option: Record<string, unknown>, band = 100) =>
      expect(categoryLabels(option, measures(band))).toBeNull();
    none({ xAxis: { type: "time" } });
    none({ xAxis: { type: "value" } });
    none({ xAxis: { type: "category", data: Array.from({ length: 40 }, (_, i) => `${i}`) } });
    none(categories(1));
    none(categories(6), 0);
    none({});
    expect(
      categoryLabels(categories(6), { ...measures(100), positionOf: () => undefined }),
    ).toBeNull();
    expect(
      categoryLabels(categories(6), { ...measures(100), positionOf: () => Number.NaN }),
    ).toBeNull();
  });
});
