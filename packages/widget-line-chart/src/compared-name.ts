/**
 * How the comparison line is named (ADR 0264). Apart from the component to test it with what the
 * server really delivers.
 */
import type { WidgetComparison, WidgetResult } from "@mixto/widgets";
import { columnLabel } from "@mixto/widgets-kit/name";

export interface ComparedName {
  /** The key under `widgets.shared.comparedName`: never one that is not true. */
  readonly kind: WidgetComparison["against"]["kind"] | "other";
  /** That of the measure compared against; empty in the rest. */
  readonly name: string;
}

export function comparedName(
  comparison: WidgetComparison,
  main: WidgetResult,
  showPeriods: boolean,
): ComparedName {
  const { kind, field } = comparison.against;
  if (kind === "measure") {
    // Without a label, by its field: that is also how its own series is named.
    const column = main.columns.find((c) => c.name === field);
    const name = columnLabel(column, field ?? null);
    return name === null ? { kind: "other", name: "" } : { kind, name };
  }
  // A loose stretch or an own calendar can only be told by its dates.
  const dated = kind === "shift" || kind === "calendar";
  if (dated && !(showPeriods && comparison.periods?.comparison)) return { kind: "other", name: "" };
  return { kind, name: "" };
}
