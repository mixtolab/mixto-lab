/**
 * The figures of an indicator widget, outside the widget (ADR 0306): the home lists the pages with
 * the first figure of each one. It names no type: it reads the slots and options the indicators
 * share (`value` or `values`, `against` and `goal`; `goodWhen`, `label` and the shape of the value)
 * and writes them with the same functions, so both places say the same.
 */
import { resolveFormat, tolerantFormatter } from "@mixto/core/format";
import type { WidgetFormat, WidgetResult } from "@mixto/widgets";
import { choice, flag, formOf, GOOD_WHEN, type GoodWhen, option } from "./choices";
import { columnLabel } from "./name";
import {
  comparedValue,
  comparisonPending,
  goalProgress,
  slotIndex,
  toNumber,
  type Writers,
  writers,
} from "./numbers";
import { trendOf } from "./spark";

export interface LeadFigure {
  /** The name of its field: only to tell one from another. */
  readonly field: string;
  readonly label: string;
  readonly text: string;
  /** What its value is, for its drawing. */
  readonly kind: "money" | "percent" | "number";
  /** `null` if the widget does not compare, or there is nothing to compare with. */
  readonly change: {
    readonly change: number;
    readonly text: string;
    /** Written in percentage points: whoever draws it adds the unit. */
    readonly points: boolean;
    readonly goodWhen: GoodWhen;
    /** The period is not over: it does not say whether it is good or bad. */
    readonly pending: boolean;
  } | null;
  readonly goal: ReturnType<Writers["progress"]> | null;
}

/** One indicator per value, or one for the whole widget. */
function optionsAt(options: unknown, position: number) {
  const each = option(options, "indicators");
  const own = Array.isArray(each) ? each[position] : options;
  return { own, form: { ...formOf(own), abbreviate: formOf(options).abbreviate } };
}

/** In the order of the widget. Empty if it has no row, or its slots are others. */
export function leadFigures(
  main: WidgetResult,
  options: unknown,
  format: WidgetFormat,
): LeadFigure[] {
  const row = main.rows[0];
  const slot = main.slots.values === undefined ? "value" : "values";
  const fields = main.slots[slot] ?? [];
  if (row === undefined) return [];
  const write = writers(format);
  return fields.map((field, position) => {
    const { own, form } = optionsAt(options, position);
    const at = slotIndex(main, slot, position);
    const column = main.columns[at];
    const value = row[at];
    const shape =
      column === undefined
        ? undefined
        : resolveFormat(column, form.format === "auto" ? {} : { kind: form.format })?.kind;
    const label = option(own, "label");
    const againstAt = slotIndex(main, "against", position);
    const previous = againstAt < 0 ? comparedValue(main, 0, field) : undefined;
    const base = previous === undefined ? row[againstAt] : previous;
    const delta = write.change(
      column,
      form,
      value,
      base,
      previous === undefined ? main.columns[againstAt] : column,
    );
    const goalAt = slotIndex(main, "goal", position);
    const progress = write.comparable(column, main.columns[goalAt])
      ? goalProgress(toNumber(value), toNumber(row[goalAt]))
      : null;
    return {
      field,
      label: typeof label === "string" && label !== "" ? label : columnLabel(column, field),
      text: write.value(column, form)(value),
      kind: shape === "currency" ? "money" : shape === "percent" ? "percent" : "number",
      change:
        delta.change === null || !flag(option(options, "showChange"), true)
          ? null
          : {
              change: delta.change,
              text: delta.text,
              points: delta.points,
              goodWhen: choice(GOOD_WHEN, option(own, "goodWhen"), "up"),
              pending:
                previous !== undefined &&
                comparisonPending(main) &&
                !flag(option(options, "judgeOpenPeriod"), false),
            },
      goal: goalAt < 0 || progress === null ? null : write.progress(progress),
    };
  });
}

export interface LeadPoint {
  /** Its date, as an axis writes it: without repeating the year. */
  readonly at: string;
  readonly value: number;
  readonly text: string;
}

/**
 * How each figure is coming along, in the order of `leadFigures`: the additional `trend` shape the
 * indicators draw as a sparkline. Empty for a figure that has none.
 */
export function leadTrends(
  history: WidgetResult | undefined,
  options: unknown,
  count: number,
  format: WidgetFormat,
): (readonly LeadPoint[])[] {
  const write = writers(format);
  const formatter = tolerantFormatter(format.environment);
  return Array.from({ length: count }, (_, position) => {
    const trend = trendOf(history, position);
    if (history === undefined || trend === null) return [];
    const dates = trend.points.map((point) => point.axis);
    const date = formatter.dateAxis(dates) ?? write.of(history.columns[trend.axisColumn]);
    const value = write.value(
      history.columns[trend.valueColumn],
      optionsAt(options, position).form,
    );
    return trend.points.map((point) => ({
      at: date(point.axis),
      value: point.value,
      text: value(point.raw),
    }));
  });
}
