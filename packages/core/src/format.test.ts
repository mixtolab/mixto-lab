/**
 * The format function (ADR 0164). Each text is written by hand: calculating it with `Intl` would
 * make the test compare with itself. The language data of Node 24.22.3 (ICU 79.1, CLDR 49.0) fix
 * them; if another version writes something different, it shows here. Spaces and invisible marks go
 * with `\u`.
 */
import { describe, expect, it } from "vitest";
import { DATASET_COLUMN_FORMATS, type DatasetColumnType } from "./datasets";
import {
  createFormatter,
  currencyDecimals,
  currencySign,
  FORMAT_REASONS,
  type FormatEnvironment,
  type FormatReason,
  type FormatResult,
  formatKindFitsType,
  formatLocales,
  formatResultText,
  isFormatLocale,
  resolveFormat,
  roundAsWritten,
  sameMagnitude,
  VALUE_FORMAT_KINDS,
  type ValueFormat,
  withoutEndingZeros,
  withoutNoise,
  withoutPadding,
  writtenNumbers,
} from "./format";

const say = (result: FormatResult): string => (result.ok ? result.text : `<${result.reason}>`);
const write = (environment: FormatEnvironment, format: ValueFormat, value: unknown): string =>
  say(createFormatter(environment).of(format)(value));

const plain = { decimals: null, compact: false };
const NUMBER: ValueFormat = { kind: "number", ...plain };
const PERCENT: ValueFormat = { kind: "percent", ...plain };
const CURRENCY: ValueFormat = { kind: "currency", ...plain };
const TWO: ValueFormat = { kind: "number", decimals: 2, compact: false };
const COMPACT: ValueFormat = { kind: "number", decimals: null, compact: true };
const BYTES: ValueFormat = { kind: "bytes" };
const SECONDS: ValueFormat = { kind: "duration", unit: "seconds" };
const date = (dateStyle: "short" | "medium" | "long" | "weekday"): ValueFormat => ({
  kind: "date",
  dateStyle,
});
const DATETIME: ValueFormat = { kind: "datetime", dateStyle: "medium", timeStyle: "short" };
const TIME: ValueFormat = { kind: "time", timeStyle: "medium" };

/** The same cases in each locale: format and value. */
const CASES = {
  decimalText: [NUMBER, "-1234567.8900"],
  fourDigits: [NUMBER, 1234],
  hugeInteger: [NUMBER, "12345678901234567891"],
  twoDecimals: [TWO, 1234567.005],
  percent: [PERCENT, "0.12345"],
  money: [CURRENCY, -1234567.5],
  moneyCompact: [{ kind: "currency", decimals: null, compact: true }, 1234567],
  compact: [COMPACT, 1234567],
  compactTwo: [{ kind: "number", decimals: 2, compact: true }, 1234567],
  roundsToZero: [TWO, -0.001],
  negativeZero: [PERCENT, -0],
  kilobytes: [BYTES, 1536],
  longDuration: [SECONDS, 100_005.25],
  negativeDuration: [{ kind: "duration", unit: "hours" }, -27.5],
  noDuration: [SECONDS, 0],
  dateMedium: [date("medium"), "2026-03-05"],
  dateShort: [date("short"), "2026-03-05"],
  dateLong: [date("long"), "2026-03-05"],
  weekday: [date("weekday"), "2026-03-05"],
  wallClock: [DATETIME, "2026-03-05T14:07:09"],
  time: [TIME, "14:07:09.25"],
  endOfDay: [{ kind: "time", timeStyle: "short" }, "24:00:00"],
} as const satisfies Record<string, readonly [ValueFormat, unknown]>;

type Written = Record<keyof typeof CASES, string> & {
  relative: readonly string[];
  list: string;
};

const NOW = new Date("2026-06-15T12:00:00Z");
/** Distances from `NOW`: seconds, minutes, hours, days, weeks, months, years and future. */
const AGO = [
  "2026-06-15T11:59:30Z",
  "2026-06-15T11:57:00Z",
  "2026-06-15T10:00:00Z",
  "2026-06-14T12:00:00Z",
  "2026-06-05T12:00:00Z",
  "2026-05-01T12:00:00Z",
  "2024-04-06T12:00:00Z",
  "2026-06-18T12:00:00Z",
];

/**
 * The afternoon mark in en-IN is set by the version of the language data of the Node that runs, not
 * by the app (ADR 0260): the official Node (the delivered image and CI) brings CLDR 48 and writes
 * «pm»; one linked to an ICU with CLDR 49 (the Mac's Homebrew one) writes «PM».
 */
const TARDE_EN_IN = Number(process.versions.cldr?.split(".")[0]) >= 49 ? "PM" : "pm";

const REGIONS: readonly { environment: FormatEnvironment; written: Written }[] = [
  {
    environment: { locale: "es", currency: "EUR" },
    written: {
      decimalText: "-1.234.567,8900",
      fourDigits: "1234",
      hugeInteger: "12.345.678.901.234.567.891",
      twoDecimals: "1.234.567,01",
      percent: "12,345\u00a0%",
      money: "-1.234.567,50\u00a0\u20ac",
      moneyCompact: "1,2\u00a0M\u00a0\u20ac",
      compact: "1,2\u00a0M",
      compactTwo: "1,23\u00a0M",
      roundsToZero: "0,00",
      negativeZero: "0\u00a0%",
      kilobytes: "1,5 kB",
      longDuration: "1 d 3 h 46 min 45 s 250 ms",
      negativeDuration: "-1 d 3 h 30 min",
      noDuration: "0 s",
      dateMedium: "5 mar 2026",
      dateShort: "5/3/26",
      dateLong: "5 de marzo de 2026",
      weekday: "jueves",
      wallClock: "5 mar 2026, 14:07",
      time: "14:07:09",
      endOfDay: "24:00",
      relative: [
        "hace 30 segundos",
        "hace 3 minutos",
        "hace 2 horas",
        "hace 1 día",
        "hace 1 semana",
        "hace 1 mes",
        "hace 2 años",
        "dentro de 3 días",
      ],
      list: "a, b y c",
    },
  },
  {
    environment: { locale: "en", currency: "USD" },
    written: {
      decimalText: "-1,234,567.8900",
      fourDigits: "1,234",
      hugeInteger: "12,345,678,901,234,567,891",
      twoDecimals: "1,234,567.01",
      percent: "12.345%",
      money: "-$1,234,567.50",
      moneyCompact: "$1.2M",
      compact: "1.2M",
      compactTwo: "1.23M",
      roundsToZero: "0.00",
      negativeZero: "0%",
      kilobytes: "1.5 kB",
      longDuration: "1 day 3 hr 46 min 45 sec 250 ms",
      negativeDuration: "-1 day 3 hr 30 min",
      noDuration: "0 sec",
      dateMedium: "Mar 5, 2026",
      dateShort: "3/5/26",
      dateLong: "March 5, 2026",
      weekday: "Thursday",
      wallClock: "Mar 5, 2026, 2:07 PM",
      time: "2:07:09 PM",
      endOfDay: "24:00",
      relative: [
        "30 seconds ago",
        "3 minutes ago",
        "2 hours ago",
        "1 day ago",
        "1 week ago",
        "1 month ago",
        "2 years ago",
        "in 3 days",
      ],
      list: "a, b, and c",
    },
  },
  {
    environment: { locale: "de-CH", currency: "CHF" },
    written: {
      decimalText: "-1'234'567.8900",
      fourDigits: "1'234",
      hugeInteger: "12'345'678'901'234'567'891",
      twoDecimals: "1'234'567.01",
      percent: "12.345%",
      money: "-CHF\u00a01'234'567.50",
      moneyCompact: "CHF\u00a01.2\u00a0Mio.",
      compact: "1.2\u00a0Mio.",
      compactTwo: "1.23\u00a0Mio.",
      roundsToZero: "0.00",
      negativeZero: "0%",
      kilobytes: "1.5 kB",
      longDuration: "1 Tg., 3 Std., 46 Min., 45 Sek. und 250 ms",
      negativeDuration: "-1 Tg., 3 Std. und 30 Min.",
      noDuration: "0 Sek.",
      dateMedium: "05.03.2026",
      dateShort: "05.03.26",
      dateLong: "5. März 2026",
      weekday: "Donnerstag",
      wallClock: "05.03.2026, 14:07",
      time: "14:07:09",
      endOfDay: "24:00",
      relative: [
        "vor 30 Sekunden",
        "vor 3 Minuten",
        "vor 2 Stunden",
        "vor 1 Tag",
        "vor 1 Woche",
        "vor 1 Monat",
        "vor 2 Jahren",
        "in 3 Tagen",
      ],
      list: "a, b und c",
    },
  },
  {
    environment: { locale: "fr-FR", currency: "KWD" },
    written: {
      decimalText: "-1\u202f234\u202f567,8900",
      fourDigits: "1\u202f234",
      hugeInteger: "12\u202f345\u202f678\u202f901\u202f234\u202f567\u202f891",
      twoDecimals: "1\u202f234\u202f567,01",
      percent: "12,345\u00a0%",
      // The currency has three decimals.
      money: "-1\u202f234\u202f567,500\u00a0KWD",
      moneyCompact: "1,2\u00a0M\u00a0KWD",
      compact: "1,2\u00a0M",
      compactTwo: "1,23\u00a0M",
      roundsToZero: "0,00",
      negativeZero: "0\u00a0%",
      kilobytes: "1,5\u202fko",
      longDuration: "1\u202fj 3\u202fh 46\u00a0min 45\u202fs 250\u202fms",
      negativeDuration: "-1\u202fj 3\u202fh 30\u00a0min",
      noDuration: "0\u202fs",
      dateMedium: "5 mars 2026",
      dateShort: "05/03/2026",
      dateLong: "5 mars 2026",
      weekday: "jeudi",
      wallClock: "5 mars 2026, 14:07",
      time: "14:07:09",
      endOfDay: "24:00",
      relative: [
        "il y a 30 secondes",
        "il y a 3 minutes",
        "il y a 2 heures",
        "il y a 1 jour",
        "il y a 1 semaine",
        "il y a 1 mois",
        "il y a 2 ans",
        "dans 3 jours",
      ],
      list: "a, b et c",
    },
  },
  {
    // Right to left, with its digits and its direction marks.
    environment: { locale: "ar-EG", currency: "JPY" },
    written: {
      decimalText:
        "\u061c-\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0667\u066b\u0668\u0669\u0660\u0660",
      fourDigits: "\u0661\u066c\u0662\u0663\u0664",
      hugeInteger:
        "\u0661\u0662\u066c\u0663\u0664\u0665\u066c\u0666\u0667\u0668\u066c\u0669\u0660\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0667\u066c\u0668\u0669\u0661",
      twoDecimals: "\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0667\u066b\u0660\u0661",
      percent: "\u0661\u0662\u066b\u0663\u0664\u0665\u066a\u061c",
      // The currency has no decimals: it is rounded.
      money: "\u061c-\u200f\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0668\u00a0JP\u00a5",
      moneyCompact: "\u200f\u0661\u066b\u0662\u00a0\u0645\u0644\u064a\u0648\u0646\u00a0JP\u00a5",
      compact: "\u0661\u066b\u0662\u00a0\u0645\u0644\u064a\u0648\u0646",
      compactTwo: "\u0661\u066b\u0662\u0663\u00a0\u0645\u0644\u064a\u0648\u0646",
      roundsToZero: "\u0660\u066b\u0660\u0660",
      negativeZero: "\u0660\u066a\u061c",
      kilobytes: "\u0661\u066b\u0665 \u0643\u064a\u0644\u0648\u0628\u0627\u064a\u062a",
      longDuration:
        "\u064a\u0648\u0645 \u0648\u0663 \u0633 \u0648\u0664\u0666 \u062f \u0648\u0664\u0665 \u062b \u0648\u0662\u0665\u0660 \u0645\u0644\u064a \u062b",
      negativeDuration: "\u061c-\u064a\u0648\u0645 \u0648\u0663 \u0633 \u0648\u0663\u0660 \u062f",
      noDuration: "\u0660 \u062b",
      dateMedium: "\u0660\u0665\u200f/\u0660\u0663\u200f/\u0662\u0660\u0662\u0666",
      dateShort: "\u0665\u200f/\u0663\u200f/\u0662\u0660\u0662\u0666",
      dateLong: "\u0665 \u0645\u0627\u0631\u0633 \u0662\u0660\u0662\u0666",
      weekday: "\u0627\u0644\u062e\u0645\u064a\u0633",
      wallClock:
        "\u0660\u0665\u200f/\u0660\u0663\u200f/\u0662\u0660\u0662\u0666\u060c \u0662:\u0660\u0667 \u0645",
      time: "\u0662:\u0660\u0667:\u0660\u0669 \u0645",
      endOfDay: "\u0662\u0664:\u0660\u0660",
      relative: [
        "\u0642\u0628\u0644 \u0663\u0660 \u062b\u0627\u0646\u064a\u0629",
        "\u0642\u0628\u0644 \u0663 \u062f\u0642\u0627\u0626\u0642",
        "\u0642\u0628\u0644 \u0633\u0627\u0639\u062a\u064a\u0646",
        "\u0642\u0628\u0644 \u064a\u0648\u0645 \u0648\u0627\u062d\u062f",
        "\u0642\u0628\u0644 \u0623\u0633\u0628\u0648\u0639 \u0648\u0627\u062d\u062f",
        "\u0642\u0628\u0644 \u0634\u0647\u0631 \u0648\u0627\u062d\u062f",
        "\u0642\u0628\u0644 \u0633\u0646\u062a\u064a\u0646",
        "\u062e\u0644\u0627\u0644 \u0663 \u0623\u064a\u0627\u0645",
      ],
      list: "a \u0648b \u0648c",
    },
  },
  {
    environment: { locale: "en-IN", currency: "INR" },
    written: {
      decimalText: "-12,34,567.8900",
      fourDigits: "1,234",
      hugeInteger: "1,23,45,67,89,01,23,45,67,891",
      twoDecimals: "12,34,567.01",
      percent: "12.345%",
      money: "-\u20b912,34,567.50",
      moneyCompact: "\u20b912.3L",
      compact: "12.3L",
      compactTwo: "12.35L",
      roundsToZero: "0.00",
      negativeZero: "0%",
      kilobytes: "1.5 kB",
      longDuration: "1 day 3 hrs 46 mins 45 secs 250 ms",
      negativeDuration: "-1 day 3 hrs 30 mins",
      noDuration: "0 secs",
      dateMedium: "5 Mar 2026",
      dateShort: "05/03/26",
      dateLong: "5 March 2026",
      weekday: "Thursday",
      wallClock: `5 Mar 2026, 2:07 ${TARDE_EN_IN}`,
      time: `2:07:09 ${TARDE_EN_IN}`,
      endOfDay: "24:00",
      relative: [
        "30 seconds ago",
        "3 minutes ago",
        "2 hours ago",
        "1 day ago",
        "1 week ago",
        "1 month ago",
        "2 years ago",
        "in 3 days",
      ],
      list: "a, b and c",
    },
  },
];

describe.each(REGIONS)("configuración regional $environment.locale", ({ environment, written }) => {
  it.each(Object.keys(CASES) as (keyof typeof CASES)[])("%s", (name) => {
    const [format, value] = CASES[name];
    expect(write(environment, format, value)).toBe(written[name]);
  });

  it("hace cuánto y listas", () => {
    const formatter = createFormatter(environment);
    expect(AGO.map((at) => say(formatter.relative(at, NOW)))).toEqual(written.relative);
    expect(formatter.list(["a", "b", "c"])).toBe(written.list);
  });
});

describe("zonas horarias", () => {
  const SECONDS_SHOWN: ValueFormat = {
    kind: "datetime",
    dateStyle: "medium",
    timeStyle: "medium",
  };
  const at = (timeZone: string, value: unknown) =>
    write({ locale: "es", timeZone }, SECONDS_SHOWN, value);

  // The expected time comes from the difference with UTC before and after each change.
  it.each([
    // From UTC-3 to UTC-4: the 23 o'clock hour repeats.
    ["America/Santiago", "2026-04-05T02:59:59Z", "4 abr 2026, 23:59:59"],
    ["America/Santiago", "2026-04-05T03:00:00Z", "4 abr 2026, 23:00:00"],
    // From UTC-4 to UTC-3: from 0 it jumps to 1.
    ["America/Santiago", "2026-09-06T03:59:59Z", "5 sept 2026, 23:59:59"],
    ["America/Santiago", "2026-09-06T04:00:00Z", "6 sept 2026, 1:00:00"],
    // From UTC+1 to UTC+2.
    ["Europe/Madrid", "2026-03-29T00:59:59Z", "29 mar 2026, 1:59:59"],
    ["Europe/Madrid", "2026-03-29T01:00:00.5Z", "29 mar 2026, 3:00:00"],
    // From UTC+2 to UTC+1: two different instants with the same clock time.
    ["Europe/Madrid", "2026-10-25T00:30:00Z", "25 oct 2026, 2:30:00"],
    ["Europe/Madrid", "2026-10-25T01:30:00Z", "25 oct 2026, 2:30:00"],
    // Half an hour and three quarters of an hour.
    ["Asia/Kolkata", "2026-03-05T20:00:00Z", "6 mar 2026, 1:30:00"],
    ["Pacific/Chatham", "2026-03-05T20:00:00Z", "6 mar 2026, 9:45:00"],
  ])("%s, %s", (timeZone, instant, expected) => {
    expect(at(timeZone, instant)).toBe(expected);
    expect(at(timeZone, new Date(instant))).toBe(expected);
  });

  it("una fecha sin hora y una hora sin zona no se corren en ninguna zona", () => {
    for (const timeZone of ["Pacific/Kiritimati", "Etc/GMT+12", "America/Santiago", undefined]) {
      const environment = { locale: "es", timeZone };
      expect(write(environment, date("medium"), "2026-03-05")).toBe("5 mar 2026");
      expect(write(environment, DATETIME, "2026-09-06T00:30:00")).toBe("6 sept 2026, 0:30");
      expect(write(environment, date("medium"), "2026-09-06T00:30:00")).toBe("6 sept 2026");
    }
  });

  it("un instante como fecha es el día de la zona", () => {
    const instant = "2026-03-05T20:00:00Z";
    expect(write({ locale: "es", timeZone: "Etc/UTC" }, date("medium"), instant)).toBe(
      "5 mar 2026",
    );
    expect(write({ locale: "es", timeZone: "Asia/Kolkata" }, date("medium"), instant)).toBe(
      "6 mar 2026",
    );
  });

  it("sin zona, un instante no se escribe con la de la máquina", () => {
    expect(write({ locale: "es" }, DATETIME, "2026-03-05T20:00:00Z")).toBe("<no_time_zone>");
    expect(write({ locale: "es" }, date("medium"), new Date(0))).toBe("<no_time_zone>");
  });

  it("las puntas del calendario", () => {
    // In a zone west of UTC it is still the year before 1: it is not written as year 1.
    expect(at("Etc/GMT+12", "0001-01-01T00:00:00Z")).toBe("<out_of_range>");
    expect(at("Etc/GMT+12", "0001-01-02T00:00:00Z")).toBe("1 ene 1, 12:00:00");
    expect(at("Etc/UTC", "0001-01-01T00:00:00Z")).toBe("1 ene 1, 0:00:00");
    expect(at("Etc/UTC", "9999-12-31T23:59:59Z")).toBe("31 dic 9999, 23:59:59");
  });

  it("el calendario es el de la fuente aunque el idioma use otro", () => {
    expect(write({ locale: "th-TH" }, date("medium"), "2026-03-05")).toBe(
      "5 \u0e21\u0e35.\u0e04. 2026",
    );
  });
});

const HARD: readonly [string, unknown, FormatReason][] = [
  ["nulo", null, "missing"],
  ["ausente", undefined, "missing"],
  ["texto vacío", "", "invalid"],
  ["espacios", "  ", "invalid"],
  ["un texto cualquiera", "doce", "invalid"],
  ["un booleano", true, "invalid"],
  ["un objeto", {}, "invalid"],
];

describe("valores difíciles", () => {
  const environment = { locale: "es", timeZone: "Etc/UTC", currency: "XTS" };
  const FORMATS: readonly ValueFormat[] = [
    NUMBER,
    PERCENT,
    CURRENCY,
    COMPACT,
    TWO,
    BYTES,
    SECONDS,
    date("medium"),
    date("weekday"),
    DATETIME,
    TIME,
  ];
  const NUMERIC = FORMATS.filter((f) => !["date", "datetime", "time"].includes(f.kind));

  it.each(HARD)("%s dice qué pasó en todas las formas", (_name, value, reason) => {
    const results = FORMATS.map((format) => createFormatter(environment).of(format)(value));
    expect(results).toEqual(FORMATS.map(() => ({ ok: false, reason })));
  });

  it.each([
    [Number.NaN, "not_a_number"],
    ["NaN", "not_a_number"],
    [Number.POSITIVE_INFINITY, "infinite"],
    [Number.NEGATIVE_INFINITY, "infinite"],
    ["-Infinity", "infinite"],
    // From 310 digits `Intl` writes «\u221e».
    ["9".repeat(301), "too_large"],
    ["9".repeat(1000), "too_large"],
    [10n ** 300n, "too_large"],
    [1e300, "too_large"],
    ["1".repeat(3000), "too_large"],
    ["1e5", "invalid"],
    ["1,5", "invalid"],
    ["0x10", "invalid"],
  ] as const)("%s en las formas de número es %s", (value, reason) => {
    for (const format of NUMERIC) {
      expect(write(environment, format, value)).toBe(`<${reason}>`);
    }
  });

  it("ningún resultado es un texto vacío ni dice NaN o infinito", () => {
    const values = [
      ...HARD.map(([, value]) => value),
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -0,
      "-0.000",
      Number.MAX_VALUE,
      Number.MIN_VALUE,
      "9".repeat(300),
      `0.${"0".repeat(500)}1`,
      new Date(Number.NaN),
      "2026-02-30",
      "24:00:01",
    ];
    for (const region of REGIONS) {
      const formatter = createFormatter({ ...region.environment, timeZone: "Etc/UTC" });
      for (const format of FORMATS) {
        for (const value of values) {
          const result = formatter.of(format)(value);
          if (result.ok) expect(result.text).toMatch(/^(?!.*(NaN|\u221e)).+$/s);
          else expect(FORMAT_REASONS).toContain(result.reason);
        }
      }
    }
  });

  it("un entero que no cabe en un número no pierde cifras", () => {
    const en = { locale: "en" };
    expect(write(en, NUMBER, "9007199254740993")).toBe("9,007,199,254,740,993");
    expect(write(en, NUMBER, -9007199254740993n)).toBe("-9,007,199,254,740,993");
    expect(write(en, PERCENT, "12345678901234567.891234")).toBe("1,234,567,890,123,456,789.1234%");
    expect(write(en, TWO, "0.125000000000000000001")).toBe("0.13");
    const longest = write(en, NUMBER, "9".repeat(300));
    expect([longest.length, longest.replaceAll(",", "")]).toEqual([399, "9".repeat(300)]);
  });

  it("sin decimales fijos salen los que trae el valor", () => {
    const en = { locale: "en" };
    expect(write(en, NUMBER, "1234.5600")).toBe("1,234.5600");
    expect(write(en, NUMBER, 0.1 + 0.2)).toBe("0.30000000000000004");
    expect(write(en, NUMBER, 1.5e-7)).toBe("0.00000015");
    expect(write(en, NUMBER, 1e21)).toBe("1,000,000,000,000,000,000,000");
    expect(write(en, PERCENT, 0.07)).toBe("7%");
    expect(write(en, PERCENT, "0.1234500")).toBe("12.34500%");
    expect(write(en, PERCENT, 1)).toBe("100%");
  });

  it("un valor muy chico no se escribe como cero", () => {
    expect(write({ locale: "en" }, NUMBER, `0.${"0".repeat(150)}123`)).toBe("1.23E-151");
    expect(write({ locale: "en" }, NUMBER, -1e-150)).toBe("-1E-150");
    // A large one with too many decimals is rounded at decimal 100.
    expect(write({ locale: "en" }, NUMBER, `1.${"1".repeat(150)}`)).toBe(`1.${"1".repeat(100)}`);
    expect(write({ locale: "en" }, NUMBER, `0.${"0".repeat(120)}`)).toBe(`0.${"0".repeat(100)}`);
  });

  it("el cero negativo no lleva signo", () => {
    for (const value of [-0, "-0", "-0.00"]) {
      expect(write({ locale: "en" }, TWO, value)).toBe("0.00");
    }
    expect(write({ locale: "en", currency: "USD" }, CURRENCY, -0.001)).toBe("$0.00");
    expect(write({ locale: "en" }, SECONDS, -0.0001)).toBe("0 sec");
  });

  it("writes the sign of an amount before its currency, whole and short, in every language", () => {
    // Nine of them write the whole amount the other way round, and the short one like this.
    const signed = { kind: "currency", ...plain, decimals: 0, signed: true } as const;
    const short = { kind: "currency", decimals: 1, compact: true, signed: true } as const;
    const chile = { locale: "es-CL", currency: "CLP" };
    expect(write(chile, signed, -175)).toBe("-$175");
    expect(write(chile, signed, 7500)).toBe("+$7.500");
    expect(write(chile, signed, 0)).toBe("$0");
    expect(write(chile, signed, -0.2)).toBe("$0");
    expect(write(chile, { ...signed, signed: false }, -1234567)).toBe("-$1.234.567");
    expect(write(chile, short, -5_800_000)).toBe("-$5,8\u00a0M");
    expect(write({ locale: "nl-NL", currency: "EUR" }, signed, -175)).toBe("-€\u00a0175");
    expect(write({ locale: "de-CH", currency: "CHF" }, signed, -175)).toBe("-CHF\u00a0175");
    for (const locale of [
      "es-CL",
      "es-VE",
      "es-PY",
      "nl-BE",
      "it-CH",
      "en-CH",
      "es",
      "en",
      "ar-EG",
    ]) {
      for (const format of [signed, short]) {
        const text = write({ locale, currency: "EUR" }, format, -5_800_000);
        // The direction marks of a language written from right to left come with its sign.
        expect(text, locale).toMatch(/^[\u200e\u200f\u061c]*[-\u2212]/);
      }
    }
  });

  it("una variación lleva su signo, y el cero no", () => {
    const delta: ValueFormat = { kind: "percent", decimals: null, compact: false, signed: true };
    const es = { locale: "es" };
    expect([0.125, -0.04, 0, -0, "0.000"].map((v) => write(es, delta, v))).toEqual([
      "+12,5\u00a0%",
      "-4\u00a0%",
      "0\u00a0%",
      "0\u00a0%",
      "0,0\u00a0%",
    ]);
    expect(write({ locale: "en" }, { ...delta, decimals: 0 }, 0.001)).toBe("0%");
    expect(write({ locale: "ar-EG" }, { ...delta, kind: "number" }, 5)).toBe("\u061c+\u0665");
    expect(write(es, delta, null)).toBe("<missing>");
  });

  it("fechas y horas que no existen", () => {
    for (const value of ["2026-02-30", "2026-13-01", "0000-01-01", "2026-3-5"]) {
      expect(write(environment, date("medium"), value)).toBe("<invalid>");
    }
    for (const value of ["2026-03-05T24:00:00", "2026-03-05T10:60:00", "2026-03-05 10:00:00"]) {
      expect(write(environment, DATETIME, value)).toBe("<invalid>");
    }
    for (const value of ["25:00:00", "24:00:01", "24:00:00.5", "23:59:60", "1:00:00"]) {
      expect(write(environment, TIME, value)).toBe("<invalid>");
    }
    expect(write({ locale: "es" }, date("medium"), "0099-02-28")).toBe("28 feb 99");
  });

  it("a una fecha sin hora no se le inventa la medianoche", () => {
    expect(write(environment, DATETIME, "2026-03-05")).toBe("<invalid>");
    expect(write(environment, TIME, "2026-03-05")).toBe("<invalid>");
  });

  it("duraciones de más de 24 horas y sus unidades", () => {
    const es = { locale: "es" };
    const of = (unit: "milliseconds" | "seconds" | "minutes" | "hours" | "days") =>
      ({ kind: "duration", unit }) as const;
    expect(write(es, of("hours"), 49)).toBe("2 d 1 h");
    expect(write(es, of("days"), 400)).toBe("400 d");
    expect(write(es, of("minutes"), "1441.5")).toBe("1 d 1 min 30 s");
    expect(write(es, of("milliseconds"), 86_400_001)).toBe("1 d 1 ms");
    expect(write(es, SECONDS, "-90")).toBe("-1 min 30 s");
    expect(write(es, of("milliseconds"), 0)).toBe("0 ms");
    expect(write(es, of("hours"), 0)).toBe("0 h");
    expect(write(es, of("days"), "999999999999")).toBe("<too_large>");
  });

  it("tamaños: de a 1024, hasta terabytes, y nunca negativos", () => {
    const en = { locale: "en" };
    expect(write(en, BYTES, 0)).toBe("0 byte");
    expect(write(en, BYTES, 1023)).toBe("1,023 byte");
    expect(write(en, BYTES, 1024)).toBe("1 kB");
    expect(write(en, BYTES, 5 * 1024 ** 2)).toBe("5 MB");
    expect(write({ locale: "es" }, BYTES, 1536)).toBe("1,5 kB");
    expect(write(en, BYTES, 1.5 * 1024 ** 3)).toBe("1.5 GB");
    expect(write(en, BYTES, String(3 * 1024 ** 5))).toBe("3,072 TB");
    expect(write(en, BYTES, -1)).toBe("<invalid>");
  });

  it("sin moneda en el entorno, un monto no inventa una", () => {
    expect(write({ locale: "es" }, CURRENCY, 5)).toBe("<no_currency>");
    expect(write({ locale: "es" }, CURRENCY, null)).toBe("<missing>");
  });

  it("hace cuánto solo vale para un instante", () => {
    const formatter = createFormatter({ locale: "es" });
    expect(say(formatter.relative(null, NOW))).toBe("<missing>");
    expect(say(formatter.relative("2026-06-15T12:00:00", NOW))).toBe("<invalid>");
    expect(say(formatter.relative("2026-06-15", NOW))).toBe("<invalid>");
    expect(say(formatter.relative(NOW, new Date(Number.NaN)))).toBe("<invalid>");
    expect(say(formatter.relative(NOW, NOW))).toBe("ahora");
  });
});

describe("el entorno y la forma", () => {
  it.each([
    [{ locale: "xx" }],
    [{ locale: "" }],
    [{ locale: "no es un idioma" }],
    [{ locale: "es", timeZone: "Marte/Base" }],
    [{ locale: "es", timeZone: "" }],
    [{ locale: "es", currency: "" }],
    [{ locale: "es", currency: "usd" }],
  ])("un entorno mal escrito se rechaza al armarlo: %j", (environment) => {
    expect(() => createFormatter(environment)).toThrow(RangeError);
  });

  it("decimales fuera de 0 a 10 y un día de la semana con hora se rechazan", () => {
    const formatter = createFormatter({ locale: "es" });
    for (const decimals of [-1, 11, 1.5]) {
      expect(() => formatter.of({ kind: "number", decimals, compact: false })).toThrow(RangeError);
    }
    expect(() =>
      formatter.of({ kind: "datetime", dateStyle: "weekday", timeStyle: "short" }),
    ).toThrow(RangeError);
  });

  it("la misma función preparada da lo mismo con valores de distintos decimales", () => {
    const format = createFormatter({ locale: "en" }).of(NUMBER);
    expect(["1.5", "2.25", "3", "4.50"].map((v) => say(format(v)))).toEqual([
      "1.5",
      "2.25",
      "3",
      "4.50",
    ]);
  });

  it("el texto de una razón lo pone quien llama", () => {
    const labels = (reason: FormatReason) => `[${reason}]`;
    expect(formatResultText({ ok: false, reason: "missing" }, labels)).toBe("[missing]");
    expect(formatResultText({ ok: true, text: "5" }, labels)).toBe("5");
  });
});

describe("el ajuste de la columna y lo que cambia el widget", () => {
  const column = (
    type: DatasetColumnType,
    format: (typeof DATASET_COLUMN_FORMATS)[number] | null = null,
    decimals: number | null = null,
  ) => ({ type, format, decimals });

  it("todo formato de un dataset es una forma de la función", () => {
    // `plain` is a number without a thousands separator; the others are named like their shape.
    const kinds = DATASET_COLUMN_FORMATS.map((f) => (f === "plain" ? "number" : f));
    expect(kinds.filter((kind) => !VALUE_FORMAT_KINDS.includes(kind))).toEqual([]);
  });

  it("la moneda de la columna manda sobre la del espacio", () => {
    const amount = { ...column("decimal", "currency", 0), currency: "USD" };
    const shape = resolveFormat(amount);
    expect(shape).toEqual({ kind: "currency", decimals: 0, compact: false, currency: "USD" });
    const write = (format: typeof shape, currency?: string) =>
      format && createFormatter({ locale: "es-CL", currency }).of(format)(1234567);
    expect(write(shape, "CLP")).toEqual({ ok: true, text: "US$1.234.567" });
    // Nor does it need the workspace to have one.
    expect(write(shape)).toEqual({ ok: true, text: "US$1.234.567" });
    // Without its own currency, the workspace's.
    expect(write(resolveFormat({ ...amount, currency: null }), "CLP")).toEqual({
      ok: true,
      text: "$1.234.567",
    });
  });

  it("la unidad va después del número y no sobrevive a otra forma", () => {
    const weight = { ...column("integer", "number"), unit: "kg" };
    const write = createFormatter({ locale: "es-CL" });
    const shape = resolveFormat(weight);
    expect(shape && write.of(shape)(12345)).toEqual({ ok: true, text: "12.345\u00a0kg" });
    expect(shape && write.of(shape)(null)).toEqual({ ok: false, reason: "missing" });
    expect(resolveFormat(weight, { kind: "percent" })).not.toHaveProperty("unit");
  });

  it("un número sin separador de miles tampoco se abrevia", () => {
    const code = column("decimal", "plain", 2);
    expect(resolveFormat(code, { compact: true, decimals: null })).toMatchObject({ decimals: 2 });
    const year = resolveFormat(column("integer", "plain"), { compact: true });
    expect(year).toEqual({ kind: "number", decimals: null, compact: false, grouping: false });
    const write = createFormatter({ locale: "es-CL" });
    expect(year && write.of(year)(2026)).toEqual({ ok: true, text: "2026" });
    expect(year && write.of(year)("1234567")).toEqual({ ok: true, text: "1234567" });
  });

  it.each([
    ["integer", "number"],
    ["decimal", "number"],
    ["float", "number"],
    ["date", "date"],
    ["datetime", "datetime"],
    ["time", "time"],
    ["text", null],
    ["boolean", null],
    ["json", null],
    ["binary", null],
  ] as const)("sin ajustes, una columna %s se muestra como %s", (type, kind) => {
    expect(resolveFormat(column(type))?.kind ?? null).toBe(kind);
  });

  it("manda el ajuste de la columna", () => {
    expect(resolveFormat(column("decimal", "currency", 0))).toEqual({
      kind: "currency",
      decimals: 0,
      compact: false,
    });
    expect(resolveFormat(column("datetime", "date"))).toEqual({
      kind: "date",
      dateStyle: "medium",
    });
  });

  it("el widget cambia cada dato por separado", () => {
    const saved = column("decimal", "percent", 3);
    expect(resolveFormat(saved, { compact: true })).toEqual({
      kind: "percent",
      decimals: 3,
      compact: true,
    });
    expect(resolveFormat(saved, { kind: "number", decimals: null })).toEqual({
      kind: "number",
      decimals: null,
      compact: false,
    });
    expect(resolveFormat(saved, { decimals: 0 })).toMatchObject({ kind: "percent", decimals: 0 });
    expect(resolveFormat(saved, { signed: true })).toMatchObject({ signed: true });
    expect(resolveFormat(column("integer"), { kind: "duration", unit: "minutes" })).toEqual({
      kind: "duration",
      unit: "minutes",
    });
    expect(resolveFormat(column("datetime"), { dateStyle: "long", timeStyle: "medium" })).toEqual({
      kind: "datetime",
      dateStyle: "long",
      timeStyle: "medium",
    });
  });

  it("una forma que no sirve para el tipo se deja de lado y queda la de abajo", () => {
    expect(resolveFormat(column("integer", "currency"), { kind: "date" })?.kind).toBe("currency");
    expect(resolveFormat(column("date"), { kind: "datetime" })?.kind).toBe("date");
    // A saved setting that no longer fits (the widget grouped and changed the type).
    expect(resolveFormat(column("integer", "date"))?.kind).toBe("number");
    expect(resolveFormat(column("text", "number"), { kind: "currency" })).toBeNull();
  });

  it("qué forma sirve para qué tipo", () => {
    const fits = (type: DatasetColumnType) =>
      VALUE_FORMAT_KINDS.filter((kind) => formatKindFitsType(kind, type));
    const numeric = ["number", "percent", "currency", "bytes", "duration"];
    expect(fits("integer")).toEqual(numeric);
    expect(fits("datetime")).toEqual(["date", "datetime"]);
    expect(fits("date")).toEqual(["date"]);
    expect(fits("time")).toEqual(["time"]);
    expect(fits("text")).toEqual([]);
  });

  it("lo resuelto escribe el valor", () => {
    const format = resolveFormat(column("decimal", "currency"), { compact: true });
    expect(format && write({ locale: "en", currency: "USD" }, format, "2500000.00")).toBe("$2.5M");
  });
});

describe("el número como queda escrito (ADR 0184)", () => {
  /** Values at the edge of each rounding: those that most easily separate two ways of rounding. */
  const EDGES = [
    0, 0.0004, 0.00049, 0.0005, 0.00051, -0.0004, -0.0005, 0.00045, 0.00055, 0.00125, 0.00135, 0.29,
    0.749473, 0.9995, 0.99949, 0.99996, 1, 1.014736, -0.1, 1e-12, -1e-12, 12.3456,
  ];

  it("redondea igual que la función de formato: el mismo cero y el mismo texto", () => {
    // The format function writes; `roundAsWritten` decides with what is written (the arrow, the
    // goal). They are compared value by value, with other digits (`ar-EG`), in percentage and in
    // number.
    for (const locale of ["es", "en", "ar-EG"]) {
      const formatter = createFormatter({ locale, timeZone: "UTC" });
      for (const [kind, digits] of [
        ["percent", 3],
        ["number", 1],
      ] as const) {
        const write = formatter.of({ kind, decimals: 1, compact: false, signed: true });
        const zero = say(write(0));
        for (const value of EDGES) {
          const text = say(write(value));
          const shown = roundAsWritten(value, digits);
          expect(text === zero, `${locale} ${kind} ${value}`).toBe(shown === 0);
          // The rounded number, written, gives the same text as the original.
          expect(say(write(shown)), `${locale} ${kind} ${value}`).toBe(text);
        }
      }
    }
  });

  it("un cero negativo es cero, y lo que no se puede redondear vuelve igual", () => {
    expect(Object.is(roundAsWritten(-0.0004, 3), 0)).toBe(true);
    expect(Object.is(roundAsWritten(-0, 1), 0)).toBe(true);
    expect(roundAsWritten(0.749473, 3)).toBe(0.749);
    expect(roundAsWritten(Number.NaN, 1)).toBeNaN();
    expect(roundAsWritten(0.25, 101)).toBe(0.25);
    expect(roundAsWritten(0.25, 1.5)).toBe(0.25);
  });

  it("takes the noise of its arithmetic off a number, and nothing that it brings", () => {
    expect(withoutNoise(0.1 + 0.2)).toBe(0.3);
    expect(withoutNoise(1.005 * 100)).toBe(100.5);
    expect(withoutNoise(-1234567.891)).toBe(-1234567.891);
    expect(withoutNoise(0)).toBe(0);
  });
});

describe("the marks of a time axis", () => {
  const { markLabel } = createFormatter({ locale: "es", timeZone: "America/Santiago" });
  const at = Date.parse("2026-08-10T16:00:00Z");
  const midnight = Date.parse("2026-08-11T04:00:00Z");
  const same = { newYear: false, newDay: false, startOfDay: false };

  it("say the year where it changes, and the day where it starts", () => {
    expect(markLabel(midnight, { unit: "year", ...same })).toBe("2026");
    expect(markLabel(midnight, { unit: "month", ...same })).toBe("ago");
    expect(markLabel(midnight, { unit: "month", ...same, newYear: true })).toBe("ago 2026");
    expect(markLabel(midnight, { unit: "day", ...same })).toBe("11 ago");
    expect(markLabel(midnight, { unit: "day", ...same, newYear: true })).toBe("11 ago 2026");
    expect(
      markLabel(midnight, { unit: "minute", newYear: false, newDay: true, startOfDay: true }),
    ).toBe("11 ago");
    expect(markLabel(at, { unit: "minute", ...same })).toBe("12:00");
    expect(markLabel(at, { unit: "minute", ...same, newDay: true })).toBe("12:00\n10 ago");
    expect(markLabel(at + 5_000, { unit: "second", ...same })).toBe("12:00:05");
  });

  it("without a zone, or with what is not a date, say nothing", () => {
    expect(createFormatter({ locale: "es" }).markLabel(at, { unit: "day", ...same })).toBeNull();
    expect(markLabel(Number.NaN, { unit: "day", ...same })).toBeNull();
  });
});

describe("los rótulos de un eje de fechas", () => {
  const axis = createFormatter({ locale: "es" }).dateAxis;
  const texts = (values: string[]) => {
    const write = axis(values);
    return write ? values.map(write) : null;
  };

  it("de un mismo año, dice el año solo en el primero", () => {
    expect(texts(["2026-01-05", "2026-03-09", "2026-05-11"])).toEqual([
      "5 ene 2026",
      "9 mar",
      "11 may",
    ]);
  });

  it("con todas en el primero de un mes, dice el mes; con todas en el primero de enero, el año", () => {
    expect(texts(["2026-01-01", "2026-02-01", "2026-03-01"])).toEqual(["ene 2026", "feb", "mar"]);
    expect(texts(["2025-01-01", "2026-01-01"])).toEqual(["2025", "2026"]);
  });

  it("leaves the year out when it is already said, unless there is more than one (ADR 0311)", () => {
    const one = ["2026-01-05", "2026-03-09"];
    expect(one.map(axis(one, true) ?? String)).toEqual(["5 ene", "9 mar"]);
    const two = ["2025-12-29", "2026-01-05"];
    expect(two.map(axis(two, true) ?? String)).toEqual(["29 dic 2025", "5 ene 2026"]);
  });

  it("writes a short period as the workspace writes its dates", () => {
    const week = (locale: string) =>
      createFormatter({ locale }).dateRange("2026-12-20", "2026-12-26").replace(/\s/g, " ");
    expect(week("en")).toBe("Dec 20 – 26");
    expect(week("es")).toBe("20–26 dic");
  });

  it("de años distintos, dice el año en todos", () => {
    expect(texts(["2025-12-01", "2026-01-01"])).toEqual(["dic 2025", "ene 2026"]);
  });

  it("con algo que no es una fecha sin hora, no rotula: el eje escribe como siempre", () => {
    expect(axis(["2026-01-05", "Norte"])).toBeNull();
    expect(axis(["2026-01-05T10:00:00Z"])).toBeNull();
    expect(axis(["2026-01-05", null])).toBeNull();
    expect(axis([])).toBeNull();
  });
});

describe("los formatos regionales que se pueden elegir", () => {
  const list = formatLocales(["es", "en"]);
  const tags = list.map((entry) => entry.tag);

  it("salen de los datos de idioma: cada país con su idioma y los pedidos", () => {
    expect(tags).toEqual(expect.arrayContaining(["es-CL", "es-US", "en-US", "de-DE", "pt-BR"]));
    expect(tags).not.toContain("es-JP");
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags.every(isFormatLocale)).toBe(true);
  });

  it("con pesos en Chile se escribe como en Chile", () => {
    const write = createFormatter({ locale: "es-CL", currency: "CLP" }).of({
      kind: "currency",
      decimals: null,
      compact: false,
    });
    expect(write(1234567)).toEqual({ ok: true, text: "$1.234.567" });
  });
});

describe("una cifra que sale de una división (ADR 0261)", () => {
  const average = { type: "decimal" as const, divided: true };
  const write = createFormatter({ locale: "es-CL", currency: "CLP" });
  const text = (
    column: Parameters<typeof resolveFormat>[0],
    value: unknown,
    override: Parameters<typeof resolveFormat>[1] = {},
  ) => {
    const shape = resolveFormat(column, override);
    return shape && say(write.of(shape)(value));
  };

  it.each([
    ["15189.660119047619047619", "15.189,66"],
    ["-15189.665", "-15.189,67"],
    ["9.000000000000000000", "9"],
    ["8.5", "8,5"],
    ["1.005", "1,01"],
    ["0.66666666666666666667", "0,667"],
    ["0.00012345678", "0,000123"],
    ["-0.000000000000000000", "0"],
  ])("sin decimales elegidos, %s se escribe %s", (value, written) => {
    expect(text(average, value)).toBe(written);
    expect(text({ ...average, type: "float" }, Number(value))).toBe(written);
  });

  it("un porcentaje es corto en lo que se lee, no en su fracción", () => {
    const rate = { ...average, format: "percent" as const };
    expect(text(rate, "0.123456789")).toBe("12,35%");
    expect(text(rate, "0.00012345678")).toBe("0,0123%");
  });

  it("lleva su unidad, y un monto, los decimales de su moneda", () => {
    expect(text({ ...average, format: "number", unit: "kg" }, "2.3456")).toBe("2,35\u00a0kg");
    expect(text({ ...average, format: "currency" }, "15189.660119")).toBe("$15.190");
    expect(text({ ...average, format: "currency", currency: "USD" }, "15189.660119")).toBe(
      "US$15.189,66",
    );
  });

  it("los decimales que elige una persona mandan, en el dataset o en el widget", () => {
    expect(text({ ...average, decimals: 4 }, "1.23456789")).toBe("1,2346");
    expect(text({ ...average, decimals: 0 }, "1.5")).toBe("2");
    expect(text(average, "1.23456789", { decimals: 6 })).toBe("1,234568");
    expect(resolveFormat(average, { decimals: 6 })).not.toHaveProperty("short");
  });

  it("lo que no sale de una división se escribe con los decimales que traiga", () => {
    expect(text({ type: "decimal" }, "15189.660119047619")).toBe("15.189,660119047619");
  });
});

describe("un número escrito por una persona", () => {
  it("se lee como lo escribe el formato del espacio", () => {
    const chile = writtenNumbers("es-CL");
    expect(chile.decimal).toBe(",");
    expect(chile.example).toBe("1.234,5");
    expect(chile.read("1.000")).toBe(1000);
    expect(chile.read("1000")).toBe(1000);
    expect(chile.read(" 1,5 ")).toBe(1.5);
    expect(chile.read("-1.234.567,25")).toBe(-1234567.25);
    const english = writtenNumbers("en-US");
    expect(english.read("1,000.5")).toBe(1000.5);
    expect(english.read("1.5")).toBe(1.5);
  });

  it("no adivina lo que no se escribe así", () => {
    const chile = writtenNumbers("es-CL");
    for (const written of ["1.5", "10.00", "1,2,3", "1,", ",5", "abc", "", "1e3", "0x10"]) {
      expect(chile.read(written), written).toBeNull();
    }
    expect(writtenNumbers("en-US").read("1,5")).toBeNull();
  });

  it("acepta un espacio donde el idioma separa los miles con uno duro", () => {
    expect(writtenNumbers("fr-FR").read("1 234,5")).toBe(1234.5);
  });
});

describe("qué cifras se pueden sumar o comparar (ADR 0223)", () => {
  const amount = (currency?: string) =>
    ({ type: "decimal", format: "currency", currency: currency ?? null }) as const;
  const measure = (unit?: string) =>
    ({ type: "decimal", format: "number", unit: unit ?? null }) as const;

  it("no, si dos columnas dicen estar en monedas o unidades distintas", () => {
    expect(sameMagnitude([amount("USD"), amount("CLP")], "CLP")).toBe(false);
    expect(sameMagnitude([amount("USD"), amount()], "CLP")).toBe(false);
    expect(sameMagnitude([measure("kg"), measure("cajas")], "CLP")).toBe(false);
    expect(sameMagnitude([amount(), measure("kg")], undefined)).toBe(false);
  });

  it("sí, si dicen lo mismo, y un monto sin moneda es de la del espacio", () => {
    expect(sameMagnitude([amount("USD"), amount()], "USD")).toBe(true);
    expect(sameMagnitude([amount(), amount()], undefined)).toBe(true);
    expect(sameMagnitude([measure("kg"), measure("kg")], "CLP")).toBe(true);
  });

  it("una columna que no dice en qué está no contradice a ninguna", () => {
    expect(sameMagnitude([amount("USD"), { type: "integer" }, measure(), undefined], "CLP")).toBe(
      true,
    );
    expect(sameMagnitude([], "CLP")).toBe(true);
  });
});

it("a currency says how many decimals its amounts are written with", () => {
  expect(["USD", "CLP", "JPY", "KWD"].map(currencyDecimals)).toEqual([2, 0, 0, 3]);
});

it("the sign of a currency is said on its own as its language writes it", () => {
  expect([currencySign("USD", "en"), currencySign("USD", "es"), currencySign("EUR", "de")]).toEqual(
    ["$", "US$", "€"],
  );
  // What is not a currency, or not a language, is still said.
  expect([currencySign("no", "en"), currencySign("EUR", "no es un idioma")]).toEqual(["no", "EUR"]);
});

describe("the short form of thousands of millions", () => {
  const short = (locale: string, value: unknown, more: Partial<ValueFormat> = {}) =>
    say(
      createFormatter({ locale, timeZone: "UTC", currency: "CLP" }).of({
        ...COMPACT,
        ...more,
      } as ValueFormat)(value),
    );

  it("goes on in millions where the language counts them that way, and keeps its figures", () => {
    const money = { kind: "currency" } as const;
    expect(short("es-CL", "10982239099", money)).toBe("$10.982\u00a0M");
    expect(short("es-CL", -10_982_239_099, money)).toBe("-$10.982\u00a0M");
    expect(short("es-CL", 1_657_100_000)).toBe("1.657\u00a0M");
    expect(short("es", 151_268_178_564)).toBe("151.268\u00a0M");
    expect(short("ca", 10_982_239_099)).toBe("10.982\u00a0M");
    // With the decimals someone chose.
    expect(short("es", 10_982_239_099, { decimals: 2 })).toBe("10.982,24\u00a0M");
  });

  it("leaves as they were the smaller ones, the larger ones, and the languages with a word for it", () => {
    expect(short("es", 936_700_000)).toBe("936,7\u00a0M");
    expect(short("es", 1_200_000_000_000)).toBe("1,2\u00a0B");
    for (const [locale, text] of [
      ["en-US", "11B"],
      ["pt-BR", "11\u00a0bi"],
      ["fr", "11\u00a0Md"],
      ["ja", "109.8億"],
    ] as const) {
      expect(short(locale, 10_982_239_099), locale).toBe(text);
    }
  });

  it("does not jump on rounding at either end", () => {
    expect(short("es", 999_940_000)).toBe("999,9\u00a0M");
    expect(short("es", 999_960_000)).toBe("1.000\u00a0M");
    expect(short("es", 999_999_400_000)).toBe("999.999\u00a0M");
    expect(short("es", 999_999_600_000)).toBe("1\u00a0B");
  });
});

describe("the zeros that end a number", () => {
  it("are taken out, and only those", () => {
    const cases = ["", "0", "000", "5", "50", "0500", "5001"];
    expect(cases.map(withoutEndingZeros)).toEqual(["", "", "", "5", "5", "05", "5001"]);
  });

  it("of a decimal leave it without its point if nothing is left after it", () => {
    const cases = ["1.50", "2.00", "100", "-0.0", "0.10", ".0", "10.01"];
    expect(cases.map(withoutPadding)).toEqual(["1.5", "2", "100", "-0", "0.1", "", "10.01"]);
  });

  // With an expression that looks for them from each zero, this figure takes more than a minute.
  it("are looked at once, also in a figure with very many before another digit", () => {
    const long = `${"0".repeat(200_000)}1`;
    const start = performance.now();
    expect(withoutEndingZeros(long)).toBe(long);
    expect(withoutPadding(`0.${long}`)).toBe(`0.${long}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
