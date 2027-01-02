/**
 * The line under a published page's title: which period it shows and when its data were read
 * (ADR 0296). It says only what is known; with nothing to say, there is no line.
 */
import type { PageVariableValue } from "@mixto/core";
import type { Formatter } from "@mixto/core/format";
import { zoneClock } from "@mixto/core/zone-clock";
import type { PageDataState } from "./data-state";
import type { ViewVariable, ViewWidget } from "./model";

/** The page's period: its date range variable, if there is exactly one and it holds a value. */
export function pagePeriod(variables: readonly ViewVariable[]): PageVariableValue | null {
  const ranges = variables.filter((v) => v.type === "date_range");
  return ranges.length === 1 ? (ranges[0]?.value ?? null) : null;
}

/**
 * The oldest moment among the data in sight. `null` while some are still coming, or if any of
 * them does not say its age: a page must not claim to be newer than what it shows.
 */
export function pageDataAsOf(
  widgets: readonly Pick<ViewWidget, "id" | "hasData">[],
  data: PageDataState,
): Date | null {
  let oldest: number | null = null;
  for (const widget of widgets) {
    if (!widget.hasData) continue;
    const state = data[widget.id];
    if (state === undefined || state.kind === "loading") return null;
    if (state.kind !== "ready") continue;
    if (state.asOf === undefined) return null;
    const at = Date.parse(state.asOf);
    oldest = oldest === null ? at : Math.min(oldest, at);
  }
  return oldest === null ? null : new Date(oldest);
}

/**
 * How a moment reads in the space's time zone: today it is just the time. Written by the single
 * format function (ADR 0164); `null` if it has no zone to read the moment in.
 */
export function updatedParts(
  at: Date,
  now: Date,
  write: Pick<Formatter, "of" | "timeZone">,
): { readonly time: string; readonly date: string | null } | null {
  const { timeZone } = write;
  if (timeZone === undefined) return null;
  const clock = zoneClock(timeZone);
  const read = clock.point(at.getTime());
  const time = write.of({ kind: "time", timeStyle: "short" })(read.time);
  const date = write.of({ kind: "date", dateStyle: "medium" })(read.date);
  if (!time.ok || !date.ok) return null;
  return {
    time: time.text,
    date: read.date === clock.dateAt(now.getTime()) ? null : date.text,
  };
}
