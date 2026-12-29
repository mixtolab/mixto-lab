import { describe, expect, it } from "vitest";
import { bandPath, bandsOf, barPath, boundsOf, markPath, positionOf, scaleOf } from "./scale";

describe("la escala del indicador con viñeta", () => {
  it("va del cero al mayor de lo que hay que mostrar, y del menor si hay negativos", () => {
    expect(scaleOf([75, 100, 60, 120])).toEqual({ start: 0, end: 120 });
    expect(scaleOf([-20, 50, null])).toEqual({ start: -20, end: 50 });
    expect(scaleOf([0, null])).toBeNull();
    expect(scaleOf([])).toBeNull();
  });

  it("ordena los límites, quita los repetidos y deja tres", () => {
    expect(boundsOf([80, null, 40, 80, 120, 200])).toEqual([40, 80, 120]);
    expect(boundsOf([null])).toEqual([]);
  });

  it("ubica un valor en el dibujo, recortado a la escala", () => {
    const scale = { start: 0, end: 200 };
    expect(positionOf(scale, 50)).toBe(25);
    expect(positionOf(scale, 300)).toBe(100);
    expect(positionOf({ start: -100, end: 100 }, 0)).toBe(50);
  });

  it("tres límites dan tres rangos; el último llega al final de la escala", () => {
    const scale = { start: 0, end: 150 };
    const bands = bandsOf(scale, [60, 90, 120], "up");
    expect(bands.map((band) => [band.from, band.to])).toEqual([
      [0, 40],
      [40, 60],
      [60, 100],
    ]);
    // If going up is good, the worst (the most intense) is the one below.
    expect(bands.map((band) => band.fill)).toEqual([
      "fill-chart-sequential-3",
      "fill-chart-sequential-2",
      "fill-chart-sequential-1",
    ]);
    expect(bandsOf(scale, [60, 90, 120], "neither").map((band) => band.fill)).toEqual(
      bands.map((band) => band.fill),
    );
    expect(bandPath(bands[0] ?? { from: 0, to: 0, fill: "" })).toBe("M0 0H40V12H0Z");
  });

  it("si lo bueno es bajar, el peor rango es el de arriba", () => {
    const bands = bandsOf({ start: 0, end: 100 }, [30, 100], "down");
    expect(bands.map((band) => [band.from, band.to, band.fill])).toEqual([
      [0, 30, "fill-chart-sequential-1"],
      [30, 100, "fill-chart-sequential-2"],
    ]);
  });

  it("sin límites no hay rangos, y uno solo no separa nada", () => {
    expect(bandsOf({ start: 0, end: 10 }, [], "up")).toEqual([]);
    expect(bandsOf({ start: 0, end: 10 }, [10], "up")).toEqual([
      { from: 0, to: 100, fill: "fill-chart-sequential-1" },
    ]);
  });

  it("la barra nace en el cero, hacia cada lado; la meta es una raya", () => {
    const scale = { start: -50, end: 150 };
    expect(barPath(scale, 100)).toBe("M25 4H75V8H25Z");
    expect(barPath(scale, -50)).toBe("M0 4H25V8H0Z");
    expect(barPath(scale, 0)).toBe("");
    expect(markPath(scale, 50)).toBe("M50 1V11");
  });
});
