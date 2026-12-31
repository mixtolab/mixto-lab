/**
 * Of the points of a line only the last is seen, and those alone between two gaps, with a ring of
 * the background color (ADR 0198 and 0215), unless it asks for all of them (`everyPoint`). A theme cannot say it: it speaks to the whole series, not to a point. Here, after the
 * library hands out the colors, each point receives its own style: the last one, opaque and with
 * its ring; the others, transparent.
 *
 * The others are still there: a transparent point still receives the cursor and touch, so it can be
 * picked (ADR 0205), and under the cursor it appears, because the theme highlight makes it opaque
 * again.
 */
import { chartScale } from "@mixto/core";
import {
  AREA_STRENGTH,
  AREA_STRENGTHS,
  type AreaStrength,
  EVERY_POINT,
  FOLLOWS,
  GROUND,
} from "./declared";

interface PointStyle {
  opacity?: number;
  stroke?: unknown;
  lineWidth?: number;
}

/** What is used of the library's model for the fill. */
export interface LineAreaModels {
  eachSeriesByType(
    type: "line",
    each: (series: {
      option: {
        areaStyle?: object | null;
        readonly [FOLLOWS]?: unknown;
        readonly [AREA_STRENGTH]?: unknown;
      };
    }) => void,
  ): void;
}

/**
 * The fill under a line lets the grid be seen (ADR 0198). Only the series that asked for it is
 * touched: a line without `areaStyle` stays without fill.
 */
export function softenLineAreas(models: LineAreaModels): void {
  models.eachSeriesByType("line", (series) => {
    const area = series.option.areaStyle;
    if (area === undefined || area === null) return;
    // A new object: the one there is that of the widget option.
    // What it is compared with goes behind: half as much, so the two are told apart where they cross.
    const share = series.option[FOLLOWS] === true ? 0.5 : 1;
    const asked = AREA_STRENGTHS[series.option[AREA_STRENGTH] as AreaStrength];
    series.option.areaStyle = { ...area, opacity: (asked ?? chartScale.areaOpacity) * share };
  });
}

/** What is used of the library's model. */
export interface LineEndModels {
  get(key: "backgroundColor" | typeof GROUND): unknown;
  eachSeriesByType(
    type: "line",
    each: (series: {
      readonly option?: { readonly [EVERY_POINT]?: unknown };
      getData(): {
        count(): number;
        /** The name of the dimension that carries the value. */
        mapDimension(axis: string): string;
        get(dimension: string, index: number): unknown;
        ensureUniqueItemVisual(index: number, key: "style"): PointStyle;
      };
      /** The category or time axis: the value goes on the other. */
      getBaseAxis(): { dim: string };
    }) => void,
  ): void;
}

const isValue = (value: unknown) => typeof value === "number" && Number.isFinite(value);

/** The last point with a value of the series, or -1 if it has none. */
function lastWithValue(count: number, valueAt: (index: number) => unknown): number {
  for (let index = count - 1; index >= 0; index -= 1) {
    if (isValue(valueAt(index))) return index;
  }
  return -1;
}

export function showLineEnds(models: LineEndModels): void {
  const background = models.get(GROUND) ?? models.get("backgroundColor");
  models.eachSeriesByType("line", (series) => {
    const data = series.getData();
    const valueDimension = data.mapDimension(series.getBaseAxis().dim === "x" ? "y" : "x");
    const last = lastWithValue(data.count(), (index) => data.get(valueDimension, index));
    const hasValue = (index: number) =>
      index >= 0 && index < data.count() && isValue(data.get(valueDimension, index));
    for (let index = 0; index < data.count(); index += 1) {
      const style = data.ensureUniqueItemVisual(index, "style");
      // A point alone between two gaps has no line on either side: without its mark it is not seen.
      const alone = hasValue(index) && !hasValue(index - 1) && !hasValue(index + 1);
      const asked = series.option?.[EVERY_POINT] === true && hasValue(index);
      if (index === last || alone || asked) {
        style.opacity = 1;
        style.stroke = background;
        style.lineWidth = chartScale.endPointRing;
      } else {
        style.opacity = 0;
      }
    }
  });
}
