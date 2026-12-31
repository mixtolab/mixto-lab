import { describe, expect, it } from "vitest";
import { calendarWriter } from "./calendar";
import {
  createFormatter,
  type FormatEnvironment,
  formatResultText,
  periodWriter,
  rangeWriter,
  type ValueFormat,
} from "./format";

/** `Intl` separates with several spaces that look the same: here only what is read matters. */
const plain = (text: string) => text.replace(/\s/gu, " ");
const write = (environment: FormatEnvironment, format: ValueFormat, value: unknown) =>
  plain(formatResultText(createFormatter(environment).of(format)(value), (r) => `<${r}>`));

const INSTANT = "2026-12-26T18:57:00Z";
const timeZone = "America/Santiago";
const day = (dateStyle: "short" | "medium" | "long" | "weekday"): ValueFormat => ({
  kind: "date",
  dateStyle,
});
const moment = (dateStyle: "short" | "medium" | "long"): ValueFormat => ({
  kind: "datetime",
  dateStyle,
  timeStyle: "short",
});
const TIME: ValueFormat = { kind: "time", timeStyle: "short" };

describe("the words of a date go in the language of the screen (ADR 0372)", () => {
  it("English with the format of Chile", () => {
    const here = { locale: "es-CL", words: "en", timeZone, currency: "CLP" };
    // Figures, currency and a date in figures: those of the format.
    expect(write(here, { kind: "currency", decimals: null, compact: false }, 1234568)).toBe(
      "$1.234.568",
    );
    expect(write(here, day("short"), "2026-12-26")).toBe("26-12-26");
    // Chile writes its medium date in figures too: it has no word to translate.
    expect(write(here, day("medium"), "2026-12-26")).toBe("26-12-2026");
    expect(write(here, day("long"), "2026-12-26")).toBe("December 26, 2026");
    expect(write(here, day("weekday"), "2026-12-26")).toBe("Saturday");
    expect(write(here, TIME, "15:57:00")).toBe("3:57 PM");
    expect(write(here, moment("short"), INSTANT)).toBe("26-12-26, 3:57 PM");
    expect(write(here, moment("long"), INSTANT)).toBe("December 26, 2026 at 3:57 PM");
  });

  it("Spanish with the format of India", () => {
    const here = { locale: "en-IN", words: "es", timeZone, currency: "INR" };
    expect(write(here, { kind: "currency", decimals: null, compact: false }, 1234568)).toBe(
      "₹12,34,568.00",
    );
    expect(write(here, day("short"), "2026-12-26")).toBe("26/12/26");
    expect(write(here, day("medium"), "2026-12-26")).toBe("26 dic 2026");
    expect(write(here, day("weekday"), "2026-12-26")).toBe("sábado");
    // India counts twelve hours: the clock is the format's; its words, the screen's.
    expect(write(here, TIME, "15:57:00")).toBe("3:57 p. m.");
    expect(write(here, moment("medium"), INSTANT)).toBe("26 dic 2026, 3:57 p. m.");
  });

  it("English with the format of Germany: twenty-four hours, and the dates in figures as there", () => {
    const here = { locale: "de-DE", words: "en", timeZone, currency: "EUR" };
    expect(write(here, day("medium"), "2026-12-26")).toBe("26.12.2026");
    expect(write(here, day("long"), "2026-12-26")).toBe("December 26, 2026");
    expect(write(here, TIME, "15:57:00")).toBe("15:57");
    expect(write(here, TIME, "00:05:00")).toBe("00:05");
    expect(write(here, moment("medium"), INSTANT)).toBe("26.12.2026, 15:57");
    expect(write(here, moment("long"), INSTANT)).toBe("December 26, 2026 at 15:57");
  });

  it.each([
    ["es-CL", "es-CL"],
    ["en-IN", "en-IN"],
    ["de-DE", "de-DE"],
    ["es", "es"],
  ])("in one same language nothing changes: %s", (locale, words) => {
    const before = createFormatter({ locale, timeZone, currency: "EUR" });
    const now = createFormatter({ locale, words, timeZone, currency: "EUR" });
    const shapes = [day("short"), day("medium"), day("long"), moment("short"), moment("long")];
    for (const shape of shapes) expect(now.of(shape)(INSTANT)).toEqual(before.of(shape)(INSTANT));
    expect(now.of(TIME)("15:57:00")).toEqual(before.of(TIME)("15:57:00"));
    expect(now.dateRange("2026-10-05", "2026-12-27")).toBe(
      before.dateRange("2026-10-05", "2026-12-27"),
    );
    const long = { kind: "duration", unit: "minutes" } as const;
    expect(now.of(long)(-1501)).toEqual(before.of(long)(-1501));
  });

  it("the labels of an axis, its marks, a period, a list and how long ago", () => {
    const format = createFormatter({ locale: "es-CL", words: "en", timeZone });
    const months = ["2026-10-01", "2026-11-01", "2026-12-01"];
    expect(months.map(format.dateAxis(months) ?? String)).toEqual(["Oct 2026", "Nov", "Dec"]);
    const at = Date.parse(INSTANT);
    expect(format.markLabel(at, { unit: "month" })).toBe("Dec");
    expect(plain(format.markLabel(at, { unit: "hour" }) ?? "")).toBe("3:57 PM");
    expect(plain(format.dateRange("2026-10-05", "2026-12-27"))).toBe("Oct 5 – Dec 27");
    expect(format.list(["a", "b", "c"])).toBe("a, b, and c");
    const ago = format.relative("2026-12-24T18:57:00Z", new Date(INSTANT));
    expect(ago).toMatchObject({ ok: true, text: "2 days ago" });
  });

  it("a length of time: its figures as the format, its units as the screen", () => {
    const minutes: ValueFormat = { kind: "duration", unit: "minutes" };
    const here = { locale: "es-CL", words: "en" };
    expect(write(here, minutes, 1501)).toBe("1 day 1 hr 1 min");
    expect(write(here, minutes, -1501)).toBe("-1 day 1 hr 1 min");
    expect(write(here, { kind: "duration", unit: "days" }, 1234)).toBe("1.234 days");
    expect(write(here, minutes, 0)).toBe("0 min");
  });

  it("a date in figures is never turned around", () => {
    // Bulgarian closes its dates in figures with a letter; English in figures says the month first.
    const text = write({ locale: "bg-BG", words: "en" }, day("short"), "2026-12-05");
    expect(text.startsWith("5.12.26")).toBe(true);
    // A year on its own has nothing to turn around: no letter of another language stays.
    expect(calendarWriter({ locale: "ja-JP", words: "en" }).year("2026-12-05")).toBe("2026");
  });

  it("the digits are figures: those of the format", () => {
    const here = { locale: "ar-EG", words: "en" };
    expect(write(here, day("long"), "2026-12-26")).toBe("December ٢٦, ٢٠٢٦");
  });

  it("what joins a date and its time has no word of another language", () => {
    const here = { locale: "fi-FI", words: "en", timeZone };
    expect(write(here, moment("short"), INSTANT)).toBe("26.12.2026, 15.57");
    expect(write(here, moment("long"), INSTANT)).toBe("December 26, 2026 at 15.57");
  });

  it("the calendar and the periods", () => {
    const here = { locale: "es-CL", words: "en" };
    const calendar = calendarWriter(here);
    expect(calendar.month("2026-12-26")).toBe("December 2026");
    expect(calendar.weekdayLong("2026-12-26")).toBe("Saturday");
    expect(calendar.date("2026-12-26")).toBe("26-12-2026");
    expect(plain(calendar.months("2026-10-01", "2026-12-01"))).toBe("Oct – Dec");
    expect(plain(rangeWriter(here)("2026-10-05", "2026-12-27", true))).toBe("Oct 5 – Dec 27, 2026");
    expect(periodWriter(here, { month: "long" })("2026-12-26", "2026-12-26")).toBe("December");
  });

  it("a language of the words nobody knows is an error, like that of the format", () => {
    expect(() => createFormatter({ locale: "es-CL", words: "xx" })).toThrow(RangeError);
  });
});
