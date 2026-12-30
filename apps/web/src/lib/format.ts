/**
 * The formatting function of `@mixto/core` (ADR 0164) as the interface uses it: it returns the
 * text, and what cannot be written it says with the `format.reasons` keys. The language is that of
 * the screen; the time zone, the one passed to it (that of the workspace, inside one).
 */
import {
  type DateStyle,
  type FormatEnvironment,
  type FormatReason,
  type FormatResult,
  formatResultText,
  type TimeStyle,
  tolerantFormatter,
  type ValueFormat,
} from "@mixto/core/format";
import { zoneClock } from "@mixto/core/zone-clock";

/**
 * With which regional format the data of a workspace is written: the one chosen in its settings
 * and, if nobody chose one, that of its language (ADR 0229).
 */
export function dataLocale(space: { locale: string; formatLocale: string | null }): string {
  return space.formatLocale ?? space.locale;
}

/**
 * That of the app screens: the screen language, with the workspace region when it is of that same
 * language. That way a sentence and the date it carries do not come out in different languages.
 */
export function screenLocale(uiLocale: string, formatLocale: string | null): string {
  if (formatLocale === null) return uiLocale;
  return new Intl.Locale(formatLocale).language === uiLocale ? formatLocale : uiLocale;
}

export interface AppFormat {
  /** A date and time. */
  dateTime(value: Date | string, dateStyle: DateStyle, timeStyle: TimeStyle): string;
  /** Only the date: of an instant, the day in the zone. */
  date(value: Date | string, dateStyle: DateStyle): string;
  /** Only the time of an instant, in the zone. */
  time(value: Date, timeStyle: TimeStyle): string;
  /** "3 minutes ago". */
  relative(value: Date | string, now: Date): string;
  /** A number; without `decimals`, the ones it brings. */
  number(value: unknown, decimals?: number): string;
  /** A fraction as a percentage. */
  percent(value: unknown, decimals?: number): string;
  /** A variation: a fraction as a percentage, with "+" when it goes up. */
  change(value: unknown): string;
  bytes(value: unknown): string;
  /** A length of time in milliseconds or in seconds. */
  duration(value: unknown, unit: "milliseconds" | "seconds"): string;
  list(items: readonly string[]): string;
}

export function appFormat(
  environment: FormatEnvironment,
  reasonText: (reason: FormatReason) => string,
): AppFormat {
  const formatter = tolerantFormatter(environment);
  const text = (result: FormatResult) => formatResultText(result, reasonText);
  const write = (format: ValueFormat, value: unknown) => text(formatter.of(format)(value));
  return {
    dateTime: (value, dateStyle, timeStyle) =>
      write({ kind: "datetime", dateStyle, timeStyle }, value),
    date: (value, dateStyle) => write({ kind: "date", dateStyle }, value),
    time: (value, timeStyle) =>
      write(
        { kind: "time", timeStyle },
        environment.timeZone === undefined
          ? null
          : zoneClock(environment.timeZone).point(value.getTime()).time,
      ),
    relative: (value, now) => text(formatter.relative(value, now)),
    number: (value, decimals) =>
      write({ kind: "number", decimals: decimals ?? null, compact: false }, value),
    percent: (value, decimals) =>
      write({ kind: "percent", decimals: decimals ?? null, compact: false }, value),
    change: (value) =>
      write({ kind: "percent", decimals: null, compact: false, signed: true }, value),
    bytes: (value) => write({ kind: "bytes" }, value),
    duration: (value, unit) => write({ kind: "duration", unit }, value),
    list: (items) => formatter.list(items),
  };
}
