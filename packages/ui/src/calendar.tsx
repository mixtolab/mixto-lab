"use client";

/**
 * The sheet of a month, our own and not the browser's (ADR 0292). It serves to choose a day or the
 * two ends of a range: whoever uses it decides what each chosen day does. Each day is a button that
 * says the whole date and whether it is chosen. It is walked like the date picker of the ARIA
 * patterns: arrows one day or one week at a time, Home and End of the week, Page Up and Page Down
 * one month at a time (with Shift, one year), Enter or Space to choose.
 *
 * It brings no texts or format of its own: the language and the day the week starts are the
 * workspace's, and the button names arrive already translated.
 */
import { calendarWriter } from "@mixto/core/calendar";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  addDays,
  addMonths,
  clampDay,
  isDay,
  monthStart,
  monthWeeks,
  weekStartOf,
  withinDays,
} from "./calendar-days";
import { iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";

export interface CalendarLabels {
  readonly previousMonth: string;
  readonly nextMonth: string;
}

export interface CalendarProps {
  /** How the days are written: the workspace format (ADR 0229). */
  readonly locale: string;
  /** The language of the month and of the days of the week, if it is another one (ADR 0372). */
  readonly words?: string | undefined;
  /** The day the week starts, from 1 (Monday) to 7 (Sunday). */
  readonly weekStart: number;
  readonly labels: CalendarLabels;
  /** What is chosen: a day (`from` equal to `to`) or a range. Empty, nothing. */
  readonly from: string;
  readonly to: string;
  /** Today in the workspace zone, to mark it. Without it, no day is marked. */
  readonly today?: string | undefined;
  readonly min?: string | undefined;
  readonly max?: string | undefined;
  readonly onPick: (day: string) => void;
  /**
   * Takes focus to the chosen day (or today) on appearing: that is how it is used inside a box that
   * opens.
   */
  readonly autoFocus?: boolean;
}

/** The day a key leads to from `focus`, or `null` if the key does not move. */
function moveFrom(focus: string, key: string, shift: boolean, weekStart: number): string | null {
  switch (key) {
    case "ArrowLeft":
      return addDays(focus, -1);
    case "ArrowRight":
      return addDays(focus, 1);
    case "ArrowUp":
      return addDays(focus, -7);
    case "ArrowDown":
      return addDays(focus, 7);
    case "Home":
      return weekStartOf(focus, weekStart);
    case "End":
      return addDays(weekStartOf(focus, weekStart), 6);
    case "PageUp":
      return addMonths(focus, shift ? -12 : -1);
    case "PageDown":
      return addMonths(focus, shift ? 12 : 1);
    default:
      return null;
  }
}

/**
 * Today according to the clock of whoever looks, only to know which month to open when nothing is
 * chosen.
 */
function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function Calendar({
  locale,
  words,
  weekStart,
  labels,
  from,
  to,
  today,
  min,
  max,
  onPick,
  autoFocus = false,
}: CalendarProps) {
  const start = isDay(from) ? from : today && isDay(today) ? today : localToday();
  const [focus, setFocus] = useState(() => clampDay(start, min, max));
  const [month, setMonth] = useState(() => monthStart(focus));
  // Focus moves with the keyboard only when it was already on the sheet (or it was asked on
  // opening).
  const moveFocus = useRef(autoFocus);
  const grid = useRef<HTMLTableElement>(null);
  const title = useId();

  const formats = useMemo(() => calendarWriter({ locale, words }), [locale, words]);
  const weeks = useMemo(() => monthWeeks(month, weekStart), [month, weekStart]);
  const header = weeks[0] ?? [];

  useEffect(() => {
    if (!moveFocus.current) return;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
  }, [focus]);

  const go = (day: string) => {
    const next = clampDay(day, min, max);
    moveFocus.current = true;
    setFocus(next);
    if (monthStart(next) !== month) setMonth(monthStart(next));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const next = moveFrom(focus, event.key, event.shiftKey, weekStart);
    if (next === null) return;
    event.preventDefault();
    go(next);
  };

  const showMonth = (count: number) => {
    const next = addMonths(month, count);
    setMonth(next);
    // The focused day moves to the month being seen, so that Tab reaches the sheet being looked at.
    moveFocus.current = false;
    setFocus(clampDay(addMonths(focus, count), min, max));
  };

  const low = from && isDay(from) ? from : "";
  const high = to && isDay(to) ? to : low;

  return (
    <div className="flex w-max flex-col gap-2">
      <div className="flex items-center gap-1">
        <p id={title} aria-live="polite" className="m-0 grow px-1 text-support font-strong">
          {formats.month(month)}
        </p>
        <button
          type="button"
          aria-label={labels.previousMonth}
          className={iconButtonClass("ghost", "small")}
          onClick={() => showMonth(-1)}
        >
          <Icon name="previous" />
        </button>
        <button
          type="button"
          aria-label={labels.nextMonth}
          className={iconButtonClass("ghost", "small")}
          onClick={() => showMonth(1)}
        >
          <Icon name="next" />
        </button>
      </div>
      <table
        ref={grid}
        aria-labelledby={title}
        onKeyDown={onKeyDown}
        className="border-separate border-spacing-0.5"
      >
        <thead>
          <tr>
            {header.map((day) => (
              <th
                key={day}
                scope="col"
                abbr={formats.weekdayLong(day)}
                className="h-control-small text-center text-caption font-regular text-muted-foreground"
              >
                {formats.weekdayShort(day)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const outside = monthStart(day) !== month;
                const edge = day === low || day === high;
                const inside = low !== "" && day > low && day < high;
                const allowed = withinDays(day, min, max);
                return (
                  <td key={day} className="p-0">
                    <button
                      type="button"
                      data-day={day}
                      tabIndex={day === focus ? 0 : -1}
                      disabled={!allowed}
                      aria-label={formats.full(day)}
                      aria-current={day === today ? "date" : undefined}
                      aria-pressed={edge || inside}
                      onClick={() => {
                        setFocus(day);
                        onPick(day);
                      }}
                      className={cn(
                        "numeric inline-flex size-control items-center justify-center rounded-theme text-caption disabled:cursor-not-allowed disabled:opacity-50",
                        edge
                          ? "bg-primary font-emphasis text-primary-foreground"
                          : inside
                            ? "bg-accent text-accent-foreground"
                            : outside
                              ? "text-muted-foreground not-disabled:hover:bg-accent"
                              : "text-foreground not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
                        day === today &&
                          !edge &&
                          "font-emphasis text-primary ring-1 ring-primary ring-inset",
                      )}
                    >
                      {formats.dayNumber(day)}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
