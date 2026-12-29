/**
 * The scatter chart option, built with what the model read. It only says data and layout: colors,
 * font and how each value is written are set by the layer (ADR 0194). The lines that split the axes
 * are two `markLine`, and each named quadrant, a `markArea` without fill (`filled: false`) that
 * goes from the corner of the lines to the edge of the drawing: the library takes to the edge the
 * corner that does not say where it is.
 */
import type { ChartOption, MarkValueIs } from "@mixto/charts";
import type { ValueFormat } from "@mixto/core/format";
import type { ScatterModel } from "./model";
import type { Quadrant } from "./options";

/** What is already written: the name of each group, of each point and of each quadrant. */
export interface ScatterNames {
  readonly groups: readonly string[];
  /** Per group and per point; `null`: the point has no name. */
  readonly points: readonly (readonly (string | null)[])[];
  readonly quadrants: Readonly<Record<Quadrant, string | null>>;
}

export interface ScatterShapes {
  readonly x: ValueFormat | null;
  readonly y: ValueFormat | null;
}

/**
 * A quadrant as the library asks for it: two corners, the first at the bottom left. What a corner
 * does not say goes to the edge of the drawing (the first, to the bottom or the left one; the
 * second, to the top or the right one). The name goes in the first, in the outer corner.
 */
export function quadrantArea(quadrant: Quadrant, x: number, y: number, name: string) {
  const right = quadrant === "topRight" || quadrant === "bottomRight";
  const top = quadrant === "topRight" || quadrant === "topLeft";
  const label = { position: `inside${top ? "Top" : "Bottom"}${right ? "Right" : "Left"}` };
  return [
    { name, label, ...(right ? { xAxis: x } : {}), ...(top ? { yAxis: y } : {}) },
    { ...(right ? {} : { xAxis: x }), ...(top ? {} : { yAxis: y }) },
  ];
}

/** How many intervals the library looks for on a value axis (its factory `splitNumber`). */
const TICKS = 5;

/**
 * The round step of an axis for an approximate interval, with the library's rule: 1, 2, 3, 5 or 10
 * times a power of ten. That way the axis built here has the marks it would have by itself.
 */
export function niceStep(rough: number): number {
  const power = 10 ** Math.floor(Math.log10(rough));
  const leading = rough / power;
  const nice = leading < 1.5 ? 1 : leading < 2.5 ? 2 : leading < 4 ? 3 : leading < 7 ? 5 : 10;
  return nice * power;
}

/**
 * From where to where an axis goes, and every how much it carries a mark. The axis covers the
 * points and the line that splits it, even if the line is set by hand outside them: if not, it
 * stayed outside the drawing and the count per quadrant spoke of a line that was not seen (contract
 * review, minor 11). And it leaves air: between the lowest or highest data and the edge there is at
 * least half a step, so that no point ends up over the axis figures or cut by the edge. The step is
 * the library's for that data, and the edge falls on a mark.
 */
export function axisScale(
  values: readonly number[],
  line: number | null,
): { readonly min?: number; readonly max?: number; readonly interval?: number } {
  if (values.length === 0) return {};
  const reached = line === null ? values : [...values, line];
  const low = Math.min(...reached);
  const high = Math.max(...reached);
  const span = high - low;
  const step = niceStep(span > 0 ? span / TICKS : Math.abs(low) || 1);
  // Without the floating point tail (5.6000000000000005), which the scale would write: it is
  // rounded to the step's decimals. It is not writing a value: the figure is still a number.
  const places = Math.max(0, -Math.floor(Math.log10(step)));
  // And without minus zero (data barely below zero give a maximum of `-0`): `|| 0` leaves it at
  // zero.
  const tidy = (value: number) => Math.round(value * 10 ** places) / 10 ** places || 0;
  return {
    min: tidy(Math.floor((low - step / 2) / step) * step),
    max: tidy(Math.ceil((high + step / 2) / step) * step),
    interval: step,
  };
}

export function scatterOption(
  model: ScatterModel,
  names: ScatterNames,
  shapes: ScatterShapes,
): ChartOption {
  // Each line says whether the person set it or it came from a calculation: the layer writes it for
  // that.
  const valueIs = (entered: boolean): MarkValueIs => (entered ? "entered" : "computed");
  const lines = [
    ...(model.xLine === null
      ? []
      : [{ xAxis: model.xLine, valueIs: valueIs(model.enteredLines.x) }]),
    ...(model.yLine === null
      ? []
      : [{ yAxis: model.yLine, valueIs: valueIs(model.enteredLines.y) }]),
  ];
  const { xLine, yLine } = model;
  const points = model.groups.flatMap((group) => group.points);
  const areas =
    xLine === null || yLine === null
      ? []
      : (Object.entries(names.quadrants) as [Quadrant, string | null][]).flatMap(
          ([quadrant, name]) => (name === null ? [] : [quadrantArea(quadrant, xLine, yLine, name)]),
        );
  const marks = {
    ...(lines.length > 0 ? { markLine: { symbol: "none", data: lines } } : {}),
    ...(areas.length > 0 ? { markArea: { filled: false, data: areas } } : {}),
  };
  return {
    tooltip: { trigger: "item" },
    xAxis: {
      type: "value",
      scale: true,
      ...axisScale(
        points.map((point) => point.x),
        model.xLine,
      ),
      ...(shapes.x ? { valueFormat: shapes.x } : {}),
    },
    yAxis: {
      type: "value",
      scale: true,
      ...axisScale(
        points.map((point) => point.y),
        model.yLine,
      ),
      ...(shapes.y ? { valueFormat: shapes.y } : {}),
    },
    series: model.groups.map((group, index) => ({
      type: "scatter",
      name: names.groups[index] ?? "",
      // The lines and quadrants belong to the whole drawing: they go once, in the first series.
      ...(index === 0 ? marks : {}),
      data: group.points.map((point, at) => {
        const name = names.points[index]?.[at] ?? null;
        // Each point is a row and declares it (ADR 0205), also those of the «Otros» group.
        const value = [point.x, point.y];
        return name === null ? { value, row: point.row } : { name, value, row: point.row };
      }),
    })),
  };
}
