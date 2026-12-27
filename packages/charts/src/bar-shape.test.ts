import { chartScale } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { type BarShapeModels, roundBarEnds, roundStackEnds } from "./bar-shape";

function barOf(option: { stack?: unknown; itemStyle?: object }, upright: boolean) {
  return { option, getBaseAxis: () => ({ isHorizontal: () => upright }) };
}

const models = (...bars: ReturnType<typeof barOf>[]): BarShapeModels => ({
  eachSeriesByType: (_type, each) => {
    for (const bar of bars) each(bar);
  },
});

const R = chartScale.barRadius;

describe("la punta de una barra", () => {
  it("una barra que crece hacia arriba lleva redondeadas las dos esquinas de arriba", () => {
    const bar = barOf({}, true);
    roundBarEnds(models(bar));
    expect(bar.option.itemStyle).toEqual({ borderRadius: [R, R, 0, 0] });
  });

  it("una barra acostada lleva redondeadas las dos de la derecha: la base queda recta sobre el eje", () => {
    const bar = barOf({}, false);
    roundBarEnds(models(bar));
    expect(bar.option.itemStyle).toEqual({ borderRadius: [0, R, R, 0] });
  });

  it("conserva lo que la serie ya traía y no escribe sobre un objeto compartido", () => {
    const shared = { borderWidth: 1 };
    const one = barOf({ itemStyle: shared }, true);
    const other = barOf({ itemStyle: shared }, false);
    roundBarEnds(models(one, other));
    expect(one.option.itemStyle).toEqual({ borderWidth: 1, borderRadius: [R, R, 0, 0] });
    expect(other.option.itemStyle).toEqual({ borderWidth: 1, borderRadius: [0, R, R, 0] });
    expect(shared).toEqual({ borderWidth: 1 });
  });

  it("una barra apilada no lleva punta", () => {
    const bar = barOf({ stack: "total" }, true);
    roundBarEnds(models(bar));
    expect(bar.option.itemStyle).toBeUndefined();
  });
});

describe("la punta de una pila", () => {
  const UP = [R, R, 0, 0];
  const radius = (item: unknown) =>
    (item as { itemStyle?: { borderRadius?: number[] } } | number | null) === null ||
    typeof item !== "object"
      ? null
      : ((item as { itemStyle?: { borderRadius?: number[] } }).itemStyle?.borderRadius ?? null);
  const tips = (option: Record<string, unknown>) =>
    (roundStackEnds(option).series as { data: unknown[] }[]).map((one) => one.data.map(radius));
  const stacked = (...data: unknown[][]) =>
    data.map((one) => ({ type: "bar", stack: "s", data: one }));

  it("la lleva la última parte de cada categoría que no es cero", () => {
    const series = stacked([1, 1, 1], [1, 0, null]);
    expect(tips({ series })).toEqual([
      [null, UP, UP],
      [UP, null, null],
    ]);
  });

  it("bajo cero crece hacia el otro lado, con su propia punta", () => {
    expect(tips({ series: stacked([2], [-1]) })).toEqual([[UP], [[0, 0, R, R]]]);
  });

  it("con las categorías en el eje vertical, la punta va a la derecha y la fila se conserva", () => {
    const series = stacked([{ value: 3, row: 7 }]);
    const [first] = roundStackEnds({ yAxis: { type: "category" }, series }).series;
    expect(first?.data).toEqual([{ value: 3, row: 7, itemStyle: { borderRadius: [0, R, R, 0] } }]);
  });

  it("no toca la opción de quien la dio, ni las barras sin pila", () => {
    const option = { series: [{ type: "bar", data: [1] }] };
    expect(roundStackEnds(option)).toBe(option);
    const series = stacked([1]);
    roundStackEnds({ series });
    expect(series[0]?.data).toEqual([1]);
  });
});
