/**
 * The date range options, read in the browser without Zod. `options.test.ts` checks that they give
 * the same as the schema of `index.ts`.
 */
import { zoneClock } from "@mixto/core";
import { flag, option } from "@mixto/widgets-kit/choices";
import { RANGE_SHORTCUTS, type RangeShortcut } from "@mixto/widgets-kit/control-text";

/** The factory shortcuts: those most asked for in a sales or usage board. */
export const DEFAULT_SHORTCUTS: readonly RangeShortcut[] = [
  "today",
  "last7",
  "last30",
  "thisMonth",
  "lastMonth",
  "thisYear",
];

export interface DateRangeOptions {
  /** Which ones it offers. They are shown in the order of `RANGE_SHORTCUTS`, each once. */
  readonly shortcuts: readonly RangeShortcut[];
  /** Offer «Otras fechas»: two dates of choice. */
  readonly custom: boolean;
  readonly showLabel: boolean;
}

export const DEFAULT_OPTIONS: DateRangeOptions = {
  shortcuts: DEFAULT_SHORTCUTS,
  custom: true,
  showLabel: true,
};

function shortcutsOf(value: unknown): readonly RangeShortcut[] {
  if (!Array.isArray(value) || value.length === 0) return DEFAULT_OPTIONS.shortcuts;
  const shortcuts = value.filter((item): item is RangeShortcut =>
    RANGE_SHORTCUTS.some((s) => s === item),
  );
  return shortcuts.length === value.length ? shortcuts : DEFAULT_OPTIONS.shortcuts;
}

export function readOptions(options: unknown): DateRangeOptions {
  return {
    shortcuts: shortcutsOf(option(options, "shortcuts")),
    custom: flag(option(options, "custom"), DEFAULT_OPTIONS.custom),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The fixed range two browser dates make (`yyyy-mm-dd`), or `null` if one is missing or the first
 * goes after the second. The dates have no time: there is no zone to apply.
 */
export function fixedRange(from: string, to: string) {
  if (!DAY.test(from) || !DAY.test(to) || from > to) return null;
  return { kind: "fixed", from, to } as const;
}

/**
 * Today in the workspace zone (ADR 0187), as `yyyy-mm-dd`, to mark it on the month sheet. If the
 * zone is not one the browser knows, no day is marked: better that than marking that of another
 * zone.
 */
export function todayIn(timeZone: string | undefined, now: Date = new Date()): string | undefined {
  if (timeZone === undefined || Number.isNaN(now.getTime())) return undefined;
  try {
    const day = zoneClock(timeZone).dateAt(now.getTime());
    return DAY.test(day) ? day : undefined;
  } catch {
    return undefined;
  }
}
