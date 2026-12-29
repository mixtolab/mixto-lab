/**
 * A time axis only receives instants that cannot be read two ways (ADR 0164). The library reads a
 * text without zone (`2026-03-05`) in the browser's local time and, with an offset like `+05:30`,
 * it eats the minutes (`parseDate`): formatted in the workspace's zone, the day or the hour would
 * come out shifted, and different on each machine. A number (milliseconds), a `Date` and an ISO
 * text ending in `Z` are good. A date without time goes on a category axis with the `date` shape,
 * which is written as it comes. And the shape of a time axis carries the time: an axis points at
 * instants (the pointer, the edges and the fine marks of the zoom), and a date-only shape would say
 * the same of two different times. Where the marks fall is calculated by the layer in the
 * workspace's zone (ADR 0169), so an option does not fix them.
 */
import { type ChartOption, ChartOptionError } from "./option";

const INSTANT_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;
/** What the library understands as "no data" or as the edge of the data. */
const NOT_A_TIME = new Set(["-", "", "dataMin", "dataMax"]);

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

function checkInstant(value: unknown, path: string): void {
  if (value === null || value === undefined) return;
  if (typeof value === "number" || value instanceof Date) return;
  if (typeof value === "string" && (INSTANT_TEXT.test(value) || NOT_A_TIME.has(value))) return;
  throw new ChartOptionError(
    path,
    "a time axis takes milliseconds, a Date or an ISO instant ending in Z",
  );
}

/** Throws `ChartOptionError` if something of a time axis could be read shifted. */
export function checkTimeAxes(option: ChartOption): void {
  const times = new Set<string>();
  for (const dim of ["xAxis", "yAxis"] as const) {
    for (const [index, raw] of listOf(option[dim]).entries()) {
      if (!isDict(raw) || raw.type !== "time") continue;
      times.add(`${dim}${index}`);
      const path = Array.isArray(option[dim]) ? `${dim}[${index}]` : dim;
      const shape = raw.valueFormat as Dict | undefined;
      if (shape !== undefined && shape.kind !== "datetime") {
        throw new ChartOptionError(`${path}.valueFormat.kind`, "a time axis shows date and time");
      }
      for (const piece of ["axisLabel", "axisTick"] as const) {
        if (isDict(raw[piece]) && raw[piece].customValues !== undefined) {
          throw new ChartOptionError(
            `${path}.${piece}.customValues`,
            "the layer places the ticks of a time axis",
          );
        }
      }
      checkInstant(raw.min, `${path}.min`);
      checkInstant(raw.max, `${path}.max`);
      const pointer = isDict(raw.axisPointer) ? raw.axisPointer.value : undefined;
      checkInstant(pointer, `${path}.axisPointer.value`);
    }
  }
  if (times.size === 0) return;
  if (option.dataset !== undefined) {
    throw new ChartOptionError("dataset", "a time axis takes its data in each series");
  }
  for (const [index, zoom] of listOf(option.dataZoom).entries()) {
    if (!isDict(zoom)) continue;
    checkInstant(zoom.startValue, `dataZoom[${index}].startValue`);
    checkInstant(zoom.endValue, `dataZoom[${index}].endValue`);
  }
  for (const [index, series] of option.series.entries()) {
    const raw: Dict = series;
    const dims = (["xAxis", "yAxis"] as const).flatMap((dim, position) =>
      times.has(`${dim}${(raw[`${dim}Index`] as number | undefined) ?? 0}`) ? [position] : [],
    );
    if (dims.length === 0 || series.type === "pie" || series.type === "funnel") continue;
    if (raw.encode !== undefined) {
      throw new ChartOptionError(`series[${index}].encode`, "is not supported on a time axis");
    }
    for (const [at, item] of listOf(raw.data).entries()) {
      const value = isDict(item) && !(item instanceof Date) ? item.value : item;
      if (value === null || value === undefined || value === "-") continue;
      const path = `series[${index}].data[${at}]`;
      if (!Array.isArray(value)) {
        throw new ChartOptionError(path, "a point on a time axis is a pair");
      }
      for (const position of dims) checkInstant(value[position], `${path}[${position}]`);
    }
  }
}
