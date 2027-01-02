/**
 * The product's formatting function (ADR 0164): the only place that turns a value into the text a
 * person reads. The server and the browser use it, so it imports nothing from `node:`.
 * `scripts/check-format.mjs` does not allow formatting anywhere else.
 *
 * It is used in three steps: `createFormatter(environment)` fixes the language, the time zone and
 * the currency; `.of(format)` prepares the shape; and the function it returns converts each value.
 * The result is a text or the reason why there is no text. Never an empty text, never `NaN` or `∞`:
 * what is shown for each reason is written by the caller, from the language keys.
 *
 * Nothing here fixes a language, a zone or a currency: they arrive in the environment.
 *
 * The browser loads it on its own, through `@mixto/core/format` (ADR 0166): that is why it
 * **imports nothing at run time**, only types. An import of another `core` module drags Zod into
 * whoever loads it; `format-leaf.test.ts` checks it.
 */
import type { DatasetColumn, DatasetColumnType } from "./datasets";

/** The cap on a column's decimals: the dataset schema and the format use it. */
export const DATASET_COLUMN_MAX_DECIMALS = 10;
/** The cap on what is written beside its figures: the same two use it. */
export const DATASET_COLUMN_UNIT_MAX_LENGTH = 16;

// ── The environment ────────────────────────────────────────────────────────────────────

export interface FormatEnvironment {
  /** BCP 47 tag: `es`, `en-IN`. It decides figures, separators, currency and dates in figures. */
  readonly locale: string;
  /**
   * BCP 47 tag of the words: months, days of the week, a.m. and p.m., units of time (ADR 0372). It is
   * that of the screen, so that a sentence and its date are not in two languages. Without it, they
   * are written as in `locale`.
   */
  readonly words?: string | undefined;
  /** IANA zone. Without it an instant cannot be written (`no_time_zone`). */
  readonly timeZone?: string | undefined;
  /** ISO 4217 code. Without it an amount cannot be written (`no_currency`). */
  readonly currency?: string | undefined;
}

// ── The shapes ─────────────────────────────────────────────────────────────────────────

export const DATE_STYLES = ["short", "medium", "long", "weekday"] as const;
export type DateStyle = (typeof DATE_STYLES)[number];
export const TIME_STYLES = ["short", "medium"] as const;
export type TimeStyle = (typeof TIME_STYLES)[number];
export const DURATION_UNITS = ["milliseconds", "seconds", "minutes", "hours", "days"] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export const VALUE_FORMAT_KINDS = [
  "number",
  "percent",
  "currency",
  "bytes",
  "date",
  "datetime",
  "time",
  "duration",
] as const;
export type ValueFormatKind = (typeof VALUE_FORMAT_KINDS)[number];

interface NumberShape {
  /**
   * Fixed decimals, from 0 to 10. `null`: whatever the value brings (in currency, those of the
   * currency).
   */
  readonly decimals: number | null;
  /** Compact form: `1,2 M`. Without fixed decimals, at most one. */
  readonly compact: boolean;
  /** A change: what goes up carries «+». Zero, and what rounds to zero, carries no sign. */
  readonly signed?: boolean | undefined;
  /**
   * With `decimals` at `null`, instead of all it brings: at most two, and for what does not reach
   * one, three significant figures, so that an average of 0.000123 does not read as zero (ADR
   * 0261).
   */
  readonly short?: boolean | undefined;
}

export type ValueFormat =
  | ({
      readonly kind: "number";
      /** What it is measured in (`kg`): it goes after the number. */
      readonly unit?: string | undefined;
      /** `false`: without a thousands separator (a year, a code). */
      readonly grouping?: boolean | undefined;
    } & NumberShape)
  /**
   * The value is a fraction: `0.25` is 25 %. That is how `share` and `ratio` come out of the
   * engine.
   */
  | ({ readonly kind: "percent" } & NumberShape)
  | ({
      readonly kind: "currency";
      /** The currency of this value (ISO 4217); without it, the environment's. */
      readonly currency?: string | undefined;
    } & NumberShape)
  /** A size in bytes, in steps of 1024. */
  | { readonly kind: "bytes" }
  | { readonly kind: "date"; readonly dateStyle: DateStyle }
  | { readonly kind: "datetime"; readonly dateStyle: DateStyle; readonly timeStyle: TimeStyle }
  | { readonly kind: "time"; readonly timeStyle: TimeStyle }
  /** A length of time, counted in `unit`. It is written in days, hours, minutes and seconds. */
  | { readonly kind: "duration"; readonly unit: DurationUnit };

/** What a widget changes on top of the column's setting. Each item is changed separately. */
export interface FormatOverride {
  readonly kind?: ValueFormatKind | undefined;
  /** `null` goes back to «whatever it brings». */
  readonly decimals?: number | null | undefined;
  readonly compact?: boolean | undefined;
  readonly signed?: boolean | undefined;
  readonly dateStyle?: DateStyle | undefined;
  readonly timeStyle?: TimeStyle | undefined;
  readonly unit?: DurationUnit | undefined;
}

const NUMERIC_TYPES: readonly DatasetColumnType[] = ["integer", "decimal", "float"];

/** Does this shape work for a value of this type? A number is not shown as a date. */
export function formatKindFitsType(kind: ValueFormatKind, type: DatasetColumnType): boolean {
  switch (kind) {
    case "date":
      return type === "date" || type === "datetime";
    case "datetime":
      return type === "datetime";
    case "time":
      return type === "time";
    default:
      return NUMERIC_TYPES.includes(type);
  }
}

function kindOfType(type: DatasetColumnType): ValueFormatKind | null {
  if (NUMERIC_TYPES.includes(type)) return "number";
  if (type === "date" || type === "datetime" || type === "time") return type;
  return null;
}

/** What in a column decides how it is written. A missing setting is as if it were `null`. */
export interface FormattedColumn {
  readonly type: DatasetColumnType;
  readonly format?: DatasetColumn["format"] | undefined;
  readonly decimals?: DatasetColumn["decimals"] | undefined;
  readonly currency?: DatasetColumn["currency"] | undefined;
  readonly unit?: DatasetColumn["unit"] | undefined;
  /**
   * The figure comes out of a division (an average, a ratio, a share): its decimals are those of
   * the calculation, not of any data. Without chosen decimals it is written short (ADR 0261).
   */
  readonly divided?: boolean | undefined;
}

/** What a figure is in: a currency or a unit. */
export interface Magnitude {
  readonly kind: "currency" | "unit";
  readonly name: string;
}

/**
 * What a column's figure is in, if it says so: the currency of an amount or the unit (ADR 0223).
 * `currency` is the workspace's, that of an amount that does not name its own.
 */
export function magnitudeOf(
  column: FormattedColumn,
  currency: string | undefined,
): Magnitude | null {
  if (column.format === "currency") {
    return { kind: "currency", name: column.currency ?? currency ?? "" };
  }
  if (column.format === "number" && column.unit) return { kind: "unit", name: column.unit };
  return null;
}

/**
 * Can the figures of these columns be added, subtracted or divided among themselves? No, if two say
 * they are in different things (dollars and pesos, kilos and boxes): the calculation would come
 * out, and it would say nothing. A column that does not say what it is in contradicts none.
 * `currency` is the workspace's, that of an amount that does not name its own.
 */
export function sameMagnitude(
  columns: readonly (FormattedColumn | undefined)[],
  currency: string | undefined,
): boolean {
  const said = columns.flatMap((column) => {
    const found = column ? magnitudeOf(column, currency) : null;
    return found === null ? [] : [`${found.kind} ${found.name}`];
  });
  return new Set(said).size <= 1;
}

/**
 * The shape a column is shown with: its type, on top of it the dataset's setting and on top of that
 * what the widget changes. A shape that does not work for the type (the widget's or the saved one)
 * is set aside and the one below remains. `null`: the type has no shape (text, boolean, JSON,
 * binary).
 */
export function resolveFormat(
  column: FormattedColumn,
  override: FormatOverride = {},
): ValueFormat | null {
  const fits = (kind: ValueFormatKind | null | undefined): kind is ValueFormatKind =>
    kind !== null && kind !== undefined && formatKindFitsType(kind, column.type);
  // «Without a thousands separator» is a number: that way the rest can be changed from a widget.
  const plain = column.format === "plain";
  const saved = column.format === "plain" ? "number" : column.format;
  const kind = [override.kind, saved, kindOfType(column.type)].find(fits);
  if (kind === undefined) return null;
  const decimals = override.decimals !== undefined ? override.decimals : (column.decimals ?? null);
  const dateStyle = override.dateStyle ?? "medium";
  const shape = {
    decimals,
    compact: override.compact ?? false,
    ...(override.signed ? { signed: true } : {}),
  };
  // Whoever chooses decimals, in the dataset or in the widget, rules. In an amount those of its
  // currency apply.
  const short = column.divided === true && decimals === null ? { short: true } : {};
  switch (kind) {
    case "number":
      return {
        kind,
        ...shape,
        ...short,
        // A year or a code is not abbreviated: «2 thousand» no longer says which one it is. Whoever
        // asks to abbreviate drops the column's decimals (they are those of the whole number), and
        // here the number stays whole.
        ...(plain
          ? {
              compact: false,
              grouping: false,
              ...(override.compact && decimals === null
                ? { decimals: column.decimals ?? null }
                : {}),
            }
          : {}),
        ...(column.unit ? { unit: column.unit } : {}),
      };
    case "percent":
      return { kind, ...shape, ...short };
    case "currency":
      return { kind, ...shape, ...(column.currency ? { currency: column.currency } : {}) };
    case "bytes":
      return { kind };
    case "date":
      return { kind, dateStyle };
    case "datetime":
      return { kind, dateStyle, timeStyle: override.timeStyle ?? "short" };
    case "time":
      return { kind, timeStyle: override.timeStyle ?? "medium" };
    case "duration":
      return { kind, unit: override.unit ?? "seconds" };
  }
}

// ── The result ─────────────────────────────────────────────────────────────────────────

/** Why there is no text. Each one has its text in the app's `format.reasons` keys. */
export const FORMAT_REASONS = [
  /** Null or absent. */
  "missing",
  "not_a_number",
  "infinite",
  /** The value is not of the requested form: a text that is not a number, a 30 February. */
  "invalid",
  /** A date outside the years 0001 to 9999 in the requested zone. */
  "out_of_range",
  /** More figures than can be written without losing any. */
  "too_large",
  "no_currency",
  "no_time_zone",
] as const;
export type FormatReason = (typeof FORMAT_REASONS)[number];

export type FormatResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: FormatReason };

const done = (text: string): FormatResult => ({ ok: true, text });
const no = (reason: FormatReason): FormatResult => ({ ok: false, reason });

/** The text of a result; what could not be written is said by `reasonText`. */
export function formatResultText(
  result: FormatResult,
  reasonText: (reason: FormatReason) => string,
): string {
  return result.ok ? result.text : reasonText(result.reason);
}

// ── Numbers ────────────────────────────────────────────────────────────────────────────

/**
 * Integer digits that `Intl` writes without trouble: from 310 it returns `∞`. The cut leaves a
 * margin for percentages, which move the point two places.
 */
const MAX_INTEGER_DIGITS = 300;
/**
 * A text longer than this is not a number from the source (the contract cuts at a thousand digits).
 */
const MAX_NUMBER_TEXT = 2_100;
/** The maximum of decimals that `Intl` accepts. */
const MAX_FRACTION_DIGITS = 100;
/** Significant figures of a value so small that its decimals do not fit. */
const TINY_SIGNIFICANT_DIGITS = 17;
/** The short form of a calculation without chosen decimals (`short`). */
const SHORT_DECIMALS = 2;
const SHORT_SIGNIFICANT_DIGITS = 3;

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const FLOAT_TEXT = /^-?\d+(?:\.(\d+))?(?:e([+-]\d+))?$/;

/**
 * A number ready for `Intl`. A text goes as text all the way to `Intl`, which reads it digit by
 * digit: passing it through `Number` first would change the last ones.
 */
interface NumberInput {
  readonly value: number | bigint | `${number}`;
  /** Decimals it brings. */
  readonly fraction: number;
  /** Less than one in absolute value and different from zero. */
  readonly small: boolean;
}

function readNumber(value: unknown): NumberInput | FormatReason {
  if (value === null || value === undefined) return "missing";
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "not_a_number";
    if (!Number.isFinite(value)) return "infinite";
    if (Math.abs(value) >= 10 ** MAX_INTEGER_DIGITS) return "too_large";
    const match = FLOAT_TEXT.exec(String(value));
    const exponent = Number(match?.[2] ?? 0);
    return {
      value,
      fraction: Math.max(0, (match?.[1]?.length ?? 0) - exponent),
      small: value !== 0 && Math.abs(value) < 1,
    };
  }
  if (typeof value === "bigint") {
    const digits = String(value < 0n ? -value : value);
    return digits.length > MAX_INTEGER_DIGITS ? "too_large" : { value, fraction: 0, small: false };
  }
  if (typeof value !== "string") return "invalid";
  if (value === "NaN") return "not_a_number";
  if (value === "Infinity" || value === "-Infinity") return "infinite";
  if (value.length > MAX_NUMBER_TEXT) return "too_large";
  if (!isPlainNumber(value)) return "invalid";
  const [whole = "", fraction = ""] = value.replace("-", "").split(".");
  const integer = whole.replace(/^0+/, "");
  if (integer.length > MAX_INTEGER_DIGITS) return "too_large";
  return { value, fraction: fraction.length, small: integer === "" && /[1-9]/.test(fraction) };
}

function isPlainNumber(text: string): text is `${number}` {
  return PLAIN_NUMBER.test(text);
}

type NumberFormatSpec = Extract<ValueFormat, { kind: "number" | "percent" | "currency" }>;

function numberFormatter(
  environment: FormatEnvironment,
  format: NumberFormatSpec,
): (value: unknown) => FormatResult {
  const { decimals, compact, kind, signed } = format;
  if (
    decimals !== null &&
    (!Number.isInteger(decimals) || decimals < 0 || decimals > DATASET_COLUMN_MAX_DECIMALS)
  ) {
    throw new RangeError(
      `decimals must be a whole number from 0 to ${DATASET_COLUMN_MAX_DECIMALS}`,
    );
  }
  const currency = (format.kind === "currency" && format.currency) || environment.currency;
  const unit = format.kind === "number" ? format.unit : undefined;
  if (kind === "currency" && currency === undefined) {
    return (value) => {
      const input = readNumber(value);
      return no(typeof input === "string" ? input : "no_currency");
    };
  }
  const base: Intl.NumberFormatOptions = {
    // A negative zero, or what rounds to zero, is written without a sign.
    signDisplay: signed ? "exceptZero" : "negative",
    ...(kind === "percent" ? { style: "percent" } : {}),
    ...(kind === "currency" ? { style: "currency", currency } : {}),
    ...(compact ? { notation: "compact" } : {}),
    ...(format.kind === "number" && format.grouping === false ? { useGrouping: false } : {}),
  };
  const make = (options: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(environment.locale, { ...base, ...options });
  const exactly = (digits: number) =>
    make({ minimumFractionDigits: digits, maximumFractionDigits: digits });

  // What does not depend on the value is built only once.
  let fixed: Intl.NumberFormat | null = null;
  if (decimals !== null) fixed = exactly(decimals);
  else if (compact) fixed = make({ minimumFractionDigits: 0, maximumFractionDigits: 1 });
  else if (kind === "currency") fixed = make({});
  // «Whatever it brings»: one per number of decimals. At most 101, from 0 to 100.
  const byDigits = new Map<number, Intl.NumberFormat>();
  let tiny: Intl.NumberFormat | null = null;

  /** The short form: `under` says whether what is going to be written does not reach one. */
  const twoDecimals =
    fixed === null && format.short ? make({ maximumFractionDigits: SHORT_DECIMALS }) : null;
  const threeDigits =
    twoDecimals === null ? null : make({ maximumSignificantDigits: SHORT_SIGNIFICANT_DIGITS });
  const under = (input: NumberInput) =>
    Math.abs(Number(input.value)) * (kind === "percent" ? 100 : 1) < 1;

  const asItComes = (input: NumberInput): Intl.NumberFormat => {
    const digits = Math.max(0, input.fraction - (kind === "percent" ? 2 : 0));
    // More decimals than fit: rounding a value smaller than one would leave it at zero.
    if (digits > MAX_FRACTION_DIGITS && input.small) {
      tiny ??= make({ notation: "scientific", maximumSignificantDigits: TINY_SIGNIFICANT_DIGITS });
      return tiny;
    }
    const capped = Math.min(digits, MAX_FRACTION_DIGITS);
    let found = byDigits.get(capped);
    if (!found) {
      found = exactly(capped);
      byDigits.set(capped, found);
    }
    return found;
  };

  const inMillions = compact && fixed !== null ? millionsWriter(fixed, decimals) : null;
  const signFirst = kind === "currency" ? signBeforeCurrency(make) : null;

  return (value) => {
    const input = readNumber(value);
    if (typeof input === "string") return no(input);
    const short = twoDecimals && threeDigits && (under(input) ? threeDigits : twoDecimals);
    const text =
      inMillions?.(input.value) ?? (fixed ?? short ?? asItComes(input)).format(input.value);
    // Non-breaking space: the unit is not left alone on another line.
    return done(unit === undefined ? (signFirst?.(text) ?? text) : `${text}\u00a0${unit}`);
  };
}

/**
 * Some languages write the sign of a whole amount after its currency («$-175») and that of its short form before
 * («-$5,8 M»): the same amount in two ways on one page. The sign goes first in both. It is asked of the
 * language, not of a list. `null`: there it already goes first. What comes before the figure does not change from
 * one amount to another, so it is looked up once and not in each one.
 */
function signBeforeCurrency(
  make: (options: Intl.NumberFormatOptions) => Intl.NumberFormat,
): ((text: string) => string) | null {
  const headOf = (parts: readonly Intl.NumberFormatPart[]) =>
    parts.slice(
      0,
      parts.findIndex(({ type }) => type === "integer"),
    );
  const join = (parts: readonly Intl.NumberFormatPart[]) =>
    parts.map(({ value }) => value).join("");
  // Without a sign: that is where the language says how its currency is separated from the figure.
  const plain = join(headOf(make({ signDisplay: "never" }).formatToParts(1)));
  const swaps = [-1, 1].flatMap((value) => {
    const head = headOf(make({}).formatToParts(value));
    const sign = head.find(({ type }) => type === "minusSign" || type === "plusSign");
    const currency = head.findIndex(({ type }) => type === "currency");
    if (sign === undefined || currency < 0 || head.indexOf(sign) < currency) return [];
    return [{ from: join(head), to: `${sign.value}${plain}` }];
  });
  if (swaps.length === 0) return null;
  return (text) => {
    const swap = swaps.find(({ from }) => text.startsWith(from));
    return swap === undefined ? text : `${swap.to}${text.slice(swap.from.length)}`;
  };
}

const MILLION = 1e6;
const THOUSAND_MILLION = 1e9;

/**
 * Some languages have no word of their own for a thousand million: they count it in millions, and from ten
 * thousand on the short form puts two words together and keeps two digits («11 mil M» for 10 982 million).
 * There the millions go on, with their thousands, which is how such a figure is read: «10.982 M». It is
 * asked of the language, not of a list. `null`: the language has the word, or this value is not one of those.
 */
function millionsWriter(
  formatter: Intl.NumberFormat,
  decimals: number | null,
): ((value: number | bigint | `${number}`) => string | null) | null {
  const wordOf = (value: number) =>
    formatter.formatToParts(value).find(({ type }) => type === "compact")?.value;
  const word = wordOf(MILLION);
  if (word === undefined || wordOf(THOUSAND_MILLION) !== word) return null;
  const { locale, numberingSystem } = formatter.resolvedOptions();
  const digits = decimals ?? 0;
  const count = new Intl.NumberFormat(locale, {
    numberingSystem,
    useGrouping: "always",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const step = 10 ** (decimals ?? 1);
  return (value) => {
    const number = Number(value);
    const millions = Math.abs(number) / MILLION;
    // What is rounded up to a thousand is one of them, and what is rounded up to a million has its own word.
    if (Math.round(millions * step) / step < 1000 || Math.round(millions) >= MILLION) return null;
    let written = false;
    return formatter
      .formatToParts(Math.sign(number) * THOUSAND_MILLION)
      .flatMap(({ type, value: text }) => {
        if (!["integer", "group", "decimal", "fraction"].includes(type)) return [text];
        if (written) return [];
        written = true;
        return [count.format(millions)];
      })
      .join("");
  };
}

// ── Sizes ──────────────────────────────────────────────────────────────────────────────

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

function bytesFormatter(environment: FormatEnvironment): (value: unknown) => FormatResult {
  const formats = BYTE_UNITS.map(
    (unit, step) =>
      new Intl.NumberFormat(environment.locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
        maximumFractionDigits: step === 0 ? 0 : 1,
      }),
  );
  return (value) => {
    const input = readNumber(value);
    if (typeof input === "string") return no(input);
    // With one decimal of the unit, the precision of `Number` is more than enough.
    let size = Number(input.value);
    if (size < 0) return no("invalid");
    let step = 0;
    while (size >= 1024 && step < BYTE_UNITS.length - 1) {
      size /= 1024;
      step += 1;
    }
    const format = formats[step];
    return format ? done(format.format(size)) : no("invalid");
  };
}

// ── Figures of one place and words of another ──────────────────────────────────────────

/** With what it is written: one language for everything, or an environment, that may tell two apart. */
export type WrittenIn = string | Pick<FormatEnvironment, "locale" | "words">;

function tonguesOf(writtenIn: WrittenIn): { readonly locale: string; readonly words: string } {
  if (typeof writtenIn === "string") return { locale: writtenIn, words: writtenIn };
  return { locale: writtenIn.locale, words: writtenIn.words ?? writtenIn.locale };
}

const LETTER = /\p{L}/u;
const TIME_PARTS: ReadonlySet<string> = new Set(["hour", "minute", "second", "dayPeriod"]);
const DATE_PARTS: ReadonlySet<string> = new Set(["weekday", "era", "year", "month", "day"]);
/** Any afternoon: to see what a shape writes, whatever the date. */
const PROBE = new Date("2026-12-26T15:57:00Z");

/** Whether a shape is said in words, by its two languages. There are few shapes: they are kept. */
const saidInWords = new Map<string, boolean>();

/**
 * Whether this shape, of a date or of a time, has to be written in the language of the words. In
 * figures (`26-12-26`, `15:57`) it belongs to the format. With the first word it goes whole to the
 * other language, which has its own order: «Dec 26», not «26 Dec».
 */
function inWords(locale: string, words: string, options: Intl.DateTimeFormatOptions): boolean {
  if (words === locale) return false;
  const key = JSON.stringify([locale, words, { ...options, timeZone: undefined }]);
  const known = saidInWords.get(key);
  if (known !== undefined) return known;
  const parts = (tag: string) => new Intl.DateTimeFormat(tag, options).formatToParts(PROBE);
  const lettered = (all: Intl.DateTimeFormatPart[]) => all.some(({ value }) => LETTER.test(value));
  const own = parts(locale);
  // A date in figures that ends in a letter (Bulgarian) stays as it is if the other language writes
  // it in figures too: with another order, the 5th of December would read as the 12th of May.
  const figures = own.some(({ type }) => type === "month") && !lettered(parts(words));
  const said = lettered(own) && !figures;
  saidInWords.set(key, said);
  return said;
}

/** How the words are written with the figures of the format: its digits and its clock. */
function wordsFormat(
  { locale, words }: { readonly locale: string; readonly words: string },
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const own = new Intl.DateTimeFormat(locale, options).resolvedOptions();
  return new Intl.DateTimeFormat(words, {
    ...options,
    numberingSystem: own.numberingSystem,
    ...(own.hourCycle === undefined ? {} : { hourCycle: own.hourCycle }),
  });
}

/**
 * Writes a date, a time or both. Each of the two goes in the language that is due to it (`inWords`);
 * what joins them, in that of the words.
 */
function momentWriter(
  writtenIn: WrittenIn,
  { timeStyle, ...date }: Intl.DateTimeFormatOptions,
): (value: Date) => string {
  const tongues = tonguesOf(writtenIn);
  const { locale, words } = tongues;
  const { calendar, timeZone, ...asked } = date;
  const options = timeStyle === undefined ? date : { ...date, timeStyle };
  const own = new Intl.DateTimeFormat(locale, options);
  if (words === locale) return (value) => own.format(value);
  const time = { calendar, timeZone, timeStyle };
  const hasDate = Object.keys(asked).length > 0;
  const dateSaid = hasDate && inWords(locale, words, date);
  const timeSaid = timeStyle !== undefined && inWords(locale, words, time);
  if (!hasDate || timeStyle === undefined) {
    const one = dateSaid || timeSaid ? wordsFormat(tongues, options) : own;
    return (value) => one.format(value);
  }
  const whole = wordsFormat(tongues, options);
  if (dateSaid && timeSaid) return (value) => whole.format(value);
  const ownDate = dateSaid ? null : new Intl.DateTimeFormat(locale, date);
  const ownTime = timeSaid ? null : new Intl.DateTimeFormat(locale, time);
  return (value) => {
    let parts = whole.formatToParts(value).map(({ type, value: text }) => ({ type, text }));
    const swap = (types: ReadonlySet<string>, format: Intl.DateTimeFormat | null) => {
      if (format === null) return;
      const first = parts.findIndex(({ type }) => types.has(type));
      const last = parts.findLastIndex(({ type }) => types.has(type));
      const text = { type: "literal" as const, text: format.format(value) };
      parts = [...parts.slice(0, first), text, ...parts.slice(last + 1)];
    };
    swap(DATE_PARTS, ownDate);
    swap(TIME_PARTS, ownTime);
    return parts.map(({ text }) => text).join("");
  };
}

// ── Durations ──────────────────────────────────────────────────────────────────────────

const UNIT_MS: Record<DurationUnit, number> = {
  milliseconds: 1,
  seconds: 1_000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};

const DURATION_PARTS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
  ["millisecond", 1],
] as const;

/** Writes an amount of a unit, and says whether its minus sign is in the text. */
type UnitFormat = (amount: number) => { readonly text: string; readonly hasSign: boolean };

const FIGURE_PARTS: ReadonlySet<string> = new Set(["minusSign", "integer", "group"]);

/** «1.234 days»: the figure as the format writes it, with the unit in the language of the words. */
function unitFormat(environment: FormatEnvironment, unit: string): UnitFormat {
  const { locale, words } = tonguesOf(environment);
  const said = new Intl.NumberFormat(words, { style: "unit", unit, unitDisplay: "short" });
  const figure = words === locale ? null : new Intl.NumberFormat(locale);
  return (amount) => {
    const parts = said.formatToParts(amount);
    const hasSign = parts.some(({ type }) => type === "minusSign");
    const first = parts.findIndex(({ type }) => FIGURE_PARTS.has(type));
    // Some languages say one or two with a word, without a figure.
    if (figure === null || first < 0) {
      return { text: parts.map(({ value }) => value).join(""), hasSign };
    }
    const last = parts.findLastIndex(({ type }) => FIGURE_PARTS.has(type));
    const around = (some: Intl.NumberFormatPart[]) => some.map(({ value }) => value).join("");
    const text = `${around(parts.slice(0, first))}${figure.format(amount)}${around(parts.slice(last + 1))}`;
    return { text, hasSign };
  };
}

/**
 * Without `Intl.DurationFormat`: it is not in all the browsers the app runs on. Each part is a unit
 * of `Intl.NumberFormat` and the list joins them the way the language joins measures.
 */
function durationFormatter(
  environment: FormatEnvironment,
  unit: DurationUnit,
): (value: unknown) => FormatResult {
  const parts = DURATION_PARTS.map(([name, size]) => ({
    name,
    size,
    format: unitFormat(environment, name),
  }));
  const { words } = tonguesOf(environment);
  const list = new Intl.ListFormat(words, { type: "unit", style: "narrow" });
  // The language's minus sign, with the direction marks that come with it.
  const negative = new Intl.NumberFormat(environment.locale).formatToParts(-1);
  const minus = negative
    .slice(
      0,
      negative.findIndex((part) => part.type === "integer"),
    )
    .map((part) => part.value)
    .join("");
  return (value) => {
    const input = readNumber(value);
    if (typeof input === "string") return no(input);
    // To the closest millisecond.
    const total = Math.round(Number(input.value) * UNIT_MS[unit]);
    if (!Number.isSafeInteger(total)) return no("too_large");
    let rest = Math.abs(total);
    const found: { amount: number; format: UnitFormat }[] = [];
    for (const { size, format } of parts) {
      const amount = Math.floor(rest / size);
      rest -= amount * size;
      if (amount > 0) found.push({ amount, format });
    }
    if (found.length === 0) {
      // Zero is said in the unit it was counted in: «0 ms» is not the same as «0 s».
      const own = parts.find((part) => `${part.name}s` === unit);
      return own ? done(own.format(0).text) : no("invalid");
    }
    const written = found.map(({ amount, format }) => format(amount).text);
    if (total >= 0) return done(list.format(written));
    // The sign goes only once, on the first part. Some languages write «one day» with a word,
    // without a number: there `Intl` swallows the sign, and that language's is put in front.
    const [first] = found;
    if (!first) return done(list.format(written));
    const signed = first.format(-first.amount);
    written[0] = signed.hasSign ? signed.text : `${minus}${written[0]}`;
    return done(list.format(written));
  };
}

// ── Dates and times ────────────────────────────────────────────────────────────────────

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_TEXT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z)?$/;
const TIME_TEXT = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;

/** The UTC instant of a clock time, or `null` if that date or time does not exist. */
function utcOf(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date | null {
  if (year < 1 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(0);
  // `setUTCFullYear` does not read a year under 100 as one of the twentieth century.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

/**
 * What has to be written and in which zone: an instant is converted to the environment's zone; a
 * date without time and a clock time without zone are written as they come (in UTC, where nothing
 * shifts them).
 */
type Moment =
  | { readonly instant: boolean; readonly date: Date; readonly hasTime: boolean }
  | FormatReason;

function readMoment(value: unknown): Moment {
  if (value === null || value === undefined) return "missing";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? "invalid"
      : { instant: true, date: value, hasTime: true };
  }
  if (typeof value !== "string") return "invalid";
  const day = DATE_TEXT.exec(value);
  if (day) {
    const date = utcOf(Number(day[1]), Number(day[2]), Number(day[3]));
    return date ? { instant: false, date, hasTime: false } : "invalid";
  }
  const full = DATETIME_TEXT.exec(value);
  if (!full) return "invalid";
  const [, y, mo, d, h, mi, s, zone] = full;
  const date = utcOf(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s));
  return date ? { instant: zone === "Z", date, hasTime: true } : "invalid";
}

/** The first days of year 1: in a zone west of UTC they are still from the previous year. */
const EARLIEST_SAFE_MS = Date.parse("0001-01-03T00:00:00Z");

function yearInRange(date: Date, timeZone: string): boolean {
  const utcYear = date.getUTCFullYear();
  if (utcYear < 0 || utcYear > 9999) return false;
  if (date.getTime() >= EARLIEST_SAFE_MS) return true;
  const era = new Intl.DateTimeFormat("en-u-ca-gregory", {
    timeZone,
    era: "short",
    year: "numeric",
  })
    .formatToParts(date)
    .find((part) => part.type === "era")?.value;
  return era === "AD";
}

function dateFormatter(
  environment: FormatEnvironment,
  format: Extract<ValueFormat, { kind: "date" | "datetime" }>,
): (value: unknown) => FormatResult {
  const options: Intl.DateTimeFormatOptions = {
    // Some languages have another calendar as their usual one: the dates are those of the source.
    calendar: "gregory",
    ...(format.dateStyle === "weekday" ? { weekday: "long" } : { dateStyle: format.dateStyle }),
  };
  if (format.kind === "datetime") {
    if (format.dateStyle === "weekday") {
      // `Intl` does not combine the standalone weekday with a time style.
      throw new RangeError("a weekday format has no time");
    }
    options.timeStyle = format.timeStyle;
  }
  const wall = momentWriter(environment, { ...options, timeZone: "UTC" });
  const { timeZone } = environment;
  const zoned = timeZone === undefined ? null : momentWriter(environment, { ...options, timeZone });
  return (value) => {
    const moment = readMoment(value);
    if (typeof moment === "string") return no(moment);
    // A date without time has no hour to show, and midnight is not made up.
    if (format.kind === "datetime" && !moment.hasTime) return no("invalid");
    if (!moment.instant) return done(wall(moment.date));
    if (zoned === null || timeZone === undefined) return no("no_time_zone");
    if (!yearInRange(moment.date, timeZone)) return no("out_of_range");
    return done(zoned(moment.date));
  };
}

function timeFormatter(
  environment: FormatEnvironment,
  timeStyle: TimeStyle,
): (value: unknown) => FormatResult {
  const format = momentWriter(environment, { timeStyle, timeZone: "UTC" });
  // The end of the day, `24:00:00`, is a different time from the midnight it starts with.
  const endOfDay = new Intl.DateTimeFormat(environment.locale, {
    hour: "2-digit",
    minute: "2-digit",
    ...(timeStyle === "medium" ? { second: "2-digit" } : {}),
    hourCycle: "h23",
    timeZone: "UTC",
  });
  const twentyFour = new Intl.NumberFormat(environment.locale, { useGrouping: false });
  return (value) => {
    if (value === null || value === undefined) return no("missing");
    const match = typeof value === "string" ? TIME_TEXT.exec(value) : null;
    if (!match) return no("invalid");
    const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (hour === 24 && minute === 0 && second === 0 && !/[1-9]/.test(match[4] ?? "")) {
      return done(
        endOfDay
          .formatToParts(new Date(0))
          .map((part) => (part.type === "hour" ? twentyFour.format(24) : part.value))
          .join(""),
      );
    }
    const date = utcOf(1970, 1, 1, hour, minute, second);
    return date ? done(format(date)) : no("invalid");
  };
}

// ── How long ago ───────────────────────────────────────────────────────────────────────

const RELATIVE_STEPS = [
  ["second", 1, 60],
  ["minute", 60, 3_600],
  ["hour", 3_600, 86_400],
  ["day", 86_400, 7 * 86_400],
  ["week", 7 * 86_400, (365 / 12) * 86_400],
  ["month", (365 / 12) * 86_400, 365 * 86_400],
  ["year", 365 * 86_400, Number.POSITIVE_INFINITY],
] as const;

// ── The labels of a date axis ──────────────────────────────────────────────────────────

/**
 * The labels of an axis that spreads dates without time: what repeats is said once. With all dates
 * on 1 January only the year goes; with all on the first of a month, the month; if not, the day and
 * the month. The year goes only with the first label when all are from the same one (the first is
 * always drawn) and with all of them when there are several. `null` if any is not a date without
 * time: the axis writes it with its shape. Only the label changes: the tooltip says the whole date.
 */
function dateAxisLabels(
  writtenIn: WrittenIn,
  values: readonly unknown[],
  yearKnown: boolean,
): ((value: unknown) => string) | null {
  const dates: Date[] = [];
  for (const value of values) {
    const moment = readMoment(value);
    if (typeof moment === "string" || moment.instant || moment.hasTime) return null;
    dates.push(moment.date);
  }
  const [first] = dates;
  if (first === undefined) return null;
  const base: Intl.DateTimeFormatOptions = { calendar: "gregory", timeZone: "UTC" };
  const firstOfMonth = dates.every((date) => date.getUTCDate() === 1);
  const unit: Intl.DateTimeFormatOptions = firstOfMonth
    ? { month: "short" }
    : { day: "numeric", month: "short" };
  const short = momentWriter(writtenIn, { ...base, ...unit });
  const full = momentWriter(writtenIn, { ...base, ...unit, year: "numeric" });
  const years = firstOfMonth && dates.every((date) => date.getUTCMonth() === 0);
  const year = momentWriter(writtenIn, { ...base, year: "numeric" });
  const oneYear = dates.every((date) => date.getUTCFullYear() === first.getUTCFullYear());
  return (value) => {
    const moment = readMoment(value);
    if (typeof moment === "string") return "";
    if (years) return year(moment.date);
    const same = moment.date.getTime() === first.getTime();
    return (oneYear && (yearKnown || !same) ? short : full)(moment.date);
  };
}

/** What a mark of a time axis is of, and what changes in it relative to the mark before. */
export interface AxisMark {
  readonly unit: "year" | "month" | "day" | "hour" | "minute" | "second" | "millisecond";
  readonly newYear?: boolean | undefined;
  readonly newDay?: boolean | undefined;
  /** It is the instant its day starts: the day says it all. */
  readonly startOfDay?: boolean | undefined;
}

/**
 * The marks of a time axis: like those of a date axis, what repeats is said once. The year goes
 * where it changes; among hours, the day goes where it starts and on the first mark. `null` if
 * there is no zone or no way of saying it shorter: the axis writes it with its shape.
 */
function markLabels(
  writtenIn: WrittenIn,
  timeZone: string | undefined,
): (value: unknown, mark: AxisMark) => string | null {
  if (timeZone === undefined) return () => null;
  const built = new Map<string, (date: Date) => string>();
  const write = (date: Date, shape: Intl.DateTimeFormatOptions) => {
    const key = JSON.stringify(shape);
    const format =
      built.get(key) ?? momentWriter(writtenIn, { calendar: "gregory", timeZone, ...shape });
    built.set(key, format);
    return format(date);
  };
  const day = { day: "numeric", month: "short" } as const;
  return (value, { unit, newYear, newDay, startOfDay }) => {
    if (typeof value !== "number" || unit === "millisecond") return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || !yearInRange(date, timeZone)) return null;
    const year = newYear ? ({ year: "numeric" } as const) : {};
    if (unit === "year") return write(date, { year: "numeric" });
    if (unit === "month") return write(date, { month: "short", ...year });
    if (unit === "day") return write(date, { ...day, ...year });
    if (newDay && startOfDay) return write(date, day);
    const time = write(date, { timeStyle: unit === "second" ? "medium" : "short" });
    // The day goes under its hour: beside it, the mark would be so wide that it would be left out.
    return newDay ? `${time}\n${write(date, day)}` : time;
  };
}

// ── A number written by a person ───────────────────────────────────────────────────────

export interface WrittenNumbers {
  /** The number written the way `locale` writes it, or `null` if it is not written like that. */
  read(text: string): number | null;
  /** A sample number written that way, to say what is expected. */
  readonly example: string;
  /** What decimals are separated with: a list of numbers cannot separate with the same thing. */
  readonly decimal: string;
  /** What thousands are grouped with; empty where they are not. */
  readonly group: string;
  /** Its digits, from 0 to 9. */
  readonly digits: readonly string[];
}

/**
 * Reads numbers written in a field the way they are shown on screen (ADR 0229): with the digits,
 * the thousands separator and the decimal separator of `locale`. It is strict: thousands are only
 * valid where that language puts them, because «1.5» in one that writes thousands with a point is
 * neither 1.5 nor 15.
 */
export function writtenNumbers(locale: string): WrittenNumbers {
  const format = new Intl.NumberFormat(locale, { useGrouping: "always" });
  const parts = format.formatToParts(1234567.5);
  const group = parts.find((part) => part.type === "group")?.value ?? "";
  const decimal = parts.find((part) => part.type === "decimal")?.value ?? ".";
  const digits = Array.from({ length: 10 }, (_, digit) => format.format(digit));
  // Some languages separate thousands with a non-breaking space: when typing, any space is valid.
  const spaced = (text: string) => text.replace(/\s/g, " ");
  const read = (written: string): number | null => {
    let text = spaced(written.trim()).replaceAll("\u2212", "-");
    for (const [value, digit] of digits.entries()) text = text.replaceAll(digit, String(value));
    const negative = text.startsWith("-");
    if (negative) text = text.slice(1);
    const [whole = "", fraction, ...rest] = text.split(decimal);
    if (rest.length > 0 || (fraction !== undefined && !/^\d+$/.test(fraction))) return null;
    const bare = group === "" ? whole : whole.replaceAll(spaced(group), "");
    if (!/^\d+$/.test(bare)) return null;
    if (bare !== whole) {
      let grouped = spaced(format.format(BigInt(bare)));
      for (const [value, digit] of digits.entries()) {
        grouped = grouped.replaceAll(digit, String(value));
      }
      if (grouped !== whole) return null;
    }
    const value = Number(`${negative ? "-" : ""}${bare}${fraction ? `.${fraction}` : ""}`);
    return Number.isFinite(value) ? value : null;
  };
  return { read, example: format.format(1234.5), decimal, group, digits };
}

// ── The regional format ────────────────────────────────────────────────────────────────

/** Language, script if needed and country or region: `es`, `es-CL`, `es-419`, `sr-Latn-RS`. */
const FORMAT_LOCALE_SHAPE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Can numbers and dates be written the way they are written in this tag? Only if `Intl` brings data
 * of its own for it: with one it does not know (`es-JP`) it would silently use another.
 */
export function isFormatLocale(tag: string): boolean {
  if (!FORMAT_LOCALE_SHAPE.test(tag)) return false;
  return new Intl.NumberFormat(tag).resolvedOptions().locale === tag;
}

export interface FormatLocale {
  readonly tag: string;
  readonly language: string;
  readonly region: string;
}

/**
 * The regional formats that can be chosen: for each country or region, that of its most likely
 * language and those of the requested languages, if there is data. The list comes from the `Intl`
 * data of whoever asks for it: no country is written here (ADR 0229).
 */
export function formatLocales(languages: readonly string[]): FormatLocale[] {
  const known = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  const found: FormatLocale[] = [];
  for (const first of LETTERS) {
    for (const second of LETTERS) {
      const region = `${first}${second}`;
      if (known.of(region) === undefined) continue;
      // A code that is no longer used leads to another (`BU` is `MM`): it is not offered twice.
      if (Intl.getCanonicalLocales(`und-${region}`)[0] !== `und-${region}`) continue;
      const likely = new Intl.Locale("und", { region }).maximize().language;
      for (const language of new Set([likely, ...languages])) {
        const tag = `${language}-${region}`;
        if (isFormatLocale(tag)) found.push({ tag, language, region });
      }
    }
  }
  return found;
}

// ── The periods ────────────────────────────────────────────────────────────────────────

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The `YYYY-MM-DD` day as the instant of its midnight in UTC; `null` if it is not a day. */
export function calendarDate(day: string): Date | null {
  const match = CALENDAR_DAY.exec(day);
  if (!match) return null;
  const [year, month, dayOfMonth] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const date = new Date(0);
  // `setUTCFullYear` and not `Date.UTC`, which reads years 0 to 99 as 1900 to 1999.
  date.setUTCFullYear(year, month, dayOfMonth);
  // A 30 February would move into March: it is not a day.
  const same =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month &&
    date.getUTCDate() === dayOfMonth;
  return same ? date : null;
}

/** Writes a period with what `parts` asks for; what is not a day is returned as is. */
export function periodWriter(writtenIn: WrittenIn, parts: Intl.DateTimeFormatOptions) {
  const options: Intl.DateTimeFormatOptions = { ...parts, calendar: "gregory", timeZone: "UTC" };
  const tongues = tonguesOf(writtenIn);
  let format: Intl.DateTimeFormat;
  try {
    format = inWords(tongues.locale, tongues.words, options)
      ? wordsFormat(tongues, options)
      : new Intl.DateTimeFormat(tongues.locale, options);
  } catch {
    format = new Intl.DateTimeFormat(undefined, options);
  }
  return (from: string, to: string) => {
    const start = calendarDate(from);
    const end = calendarDate(to);
    if (start === null || end === null) return `${from} – ${to}`;
    return format.formatRange(start, end);
  };
}

/** Writes a calendar period; what is not a day is returned as is. */
export function rangeWriter(
  writtenIn: WrittenIn,
): (from: string, to: string, withYear: boolean) => string {
  const parts = { day: "numeric", month: "short" } as const;
  const short = periodWriter(writtenIn, parts);
  const long = periodWriter(writtenIn, { ...parts, year: "numeric" });
  return (from, to, withYear) => {
    return (withYear ? long : short)(from, to);
  };
}

// ── The formatter ──────────────────────────────────────────────────────────────────────

export interface Formatter {
  /**
   * The zone it writes an instant with. Whoever needs to do calculations in that same zone (the
   * marks of a time axis, ADR 0169) takes it from here: that way there are not two that might not
   * match.
   */
  readonly timeZone: string | undefined;
  /**
   * The function that writes values with one shape. Building it is the expensive part: it is stored
   * and reused.
   */
  of(format: ValueFormat): (value: unknown) => FormatResult;
  /**
   * The labels of a date axis without time, without repeating the year (`dateAxisLabels`). With
   * `yearKnown`, dates of a single year do not say it at all: it is already said beside the chart.
   */
  dateAxis(values: readonly unknown[], yearKnown?: boolean): ((value: unknown) => string) | null;
  /** A mark of a time axis, without repeating what the one before said (`markLabels`). */
  markLabel(value: unknown, mark: AxisMark): string | null;
  /** A short period of two calendar days: «14–20 dic», with its year if asked. */
  dateRange(from: string, to: string, withYear?: boolean): string;
  /** «3 minutes ago», «in 2 days»: from `value` (an instant) relative to `now`. */
  relative(value: unknown, now: Date): FormatResult;
  /** «a, b and c». */
  list(items: readonly string[]): string;
}

/**
 * A badly written environment is a configuration error and is reported when building the formatter.
 * A language that `Intl` does not know is rejected: otherwise it would silently use the machine's,
 * which on the server and in the browser is different.
 */
export function createFormatter(environment: FormatEnvironment): Formatter {
  const { locale, timeZone, currency } = environment;
  const { words } = tonguesOf(environment);
  for (const tag of new Set([locale, words])) {
    if (Intl.NumberFormat.supportedLocalesOf([tag]).length === 0) {
      throw new RangeError(`unsupported locale: ${tag}`);
    }
  }
  // Throws `RangeError` with a zone that does not exist.
  if (timeZone !== undefined) new Intl.DateTimeFormat(locale, { timeZone });
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) {
    throw new RangeError(`not an ISO 4217 currency code: ${currency}`);
  }
  return {
    timeZone,
    dateAxis: (values, yearKnown = false) => dateAxisLabels(environment, values, yearKnown),
    markLabel: markLabels(environment, timeZone),
    dateRange: (from, to, withYear = false) => rangeWriter(environment)(from, to, withYear),
    of(format) {
      switch (format.kind) {
        case "number":
        case "percent":
        case "currency":
          return numberFormatter(environment, format);
        case "bytes":
          return bytesFormatter(environment);
        case "duration":
          return durationFormatter(environment, format.unit);
        case "date":
        case "datetime":
          return dateFormatter(environment, format);
        case "time":
          return timeFormatter(environment, format.timeStyle);
      }
    },
    relative(value, now) {
      const moment = readMoment(value);
      if (typeof moment === "string") return no(moment);
      // Only an instant is at a distance from another.
      if (!moment.instant || Number.isNaN(now.getTime())) return no("invalid");
      const seconds = (moment.date.getTime() - now.getTime()) / 1000;
      // The same units and the same rounding that the interface used with next-intl.
      const step = RELATIVE_STEPS.find(([, , below]) => Math.abs(seconds) < below);
      if (!step) return no("invalid");
      const [unit, size] = step;
      return done(
        new Intl.RelativeTimeFormat(words, {
          numeric: unit === "second" ? "auto" : "always",
        }).format(Math.round(seconds / size), unit),
      );
    },
    list(items) {
      return new Intl.ListFormat(words, { type: "conjunction" }).format(items);
    },
  };
}

/**
 * The function as used by whoever draws in a browser. A workspace's zone is validated by the
 * server, and someone's browser may be older and not know it. That cannot bring the screen down: it
 * goes on without a zone, and each instant says «no time zone» instead of being shown in another. A
 * badly written language or currency do fail.
 */
export function tolerantFormatter(environment: FormatEnvironment): Formatter {
  try {
    return createFormatter(environment);
  } catch (error) {
    if (!(error instanceof RangeError) || environment.timeZone === undefined) throw error;
    return createFormatter({ ...environment, timeZone: undefined });
  }
}

// ── The number as it ends up written ───────────────────────────────────────────────────

/** How many decimals an amount of that currency is written with: 2 in USD, 0 in JPY. */
export function currencyDecimals(currency: string): number {
  const written = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions();
  return written.maximumFractionDigits ?? 2;
}

/** How a currency is said on its own, for the name of what is written without it: «$», «€», «CHF». */
export function currencySign(currency: string, locale: string): string {
  const parts = (tag: string | undefined) =>
    new Intl.NumberFormat(tag, { style: "currency", currency }).formatToParts(0);
  const signOf = (tag: string | undefined) =>
    parts(tag).find((part) => part.type === "currency")?.value ?? currency;
  try {
    return signOf(locale);
  } catch {
    return currency;
  }
}

/** A writer without a language per number of decimals: at most one for each value from 0 to 100. */
const roundingWriters = new Map<number, Intl.NumberFormat>();

/**
 * The number read in the text of a number written with `decimals` fixed decimals:
 * `roundAsWritten(0.0004, 3)` is `0`, because `0,0004` with three decimals is written `0,000`. It
 * serves to decide with what the person reads (the arrow of a change, whether a goal was met) and
 * not with what the calculation gave (ADR 0184). It rounds with `Intl` and its default mode, the
 * same one this function writes with; a percentage with `d` decimals is its fraction with `d + 2`.
 * A negative zero is zero; what is not a finite number, or decimals outside 0 to 100, is returned
 * as is.
 */
export function roundAsWritten(value: number, decimals: number): number {
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MAX_FRACTION_DIGITS
  ) {
    return value;
  }
  let writer = roundingWriters.get(decimals);
  if (!writer) {
    writer = new Intl.NumberFormat("en", {
      numberingSystem: "latn",
      useGrouping: false,
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals,
    });
    roundingWriters.set(decimals, writer);
  }
  const read = Number(writer.format(value));
  return read === 0 ? 0 : read;
}

/** The significant digits of a number that a computer keeps whole: what goes after them is noise. */
const SURE_DIGITS = 15;

/** A number without the noise of its arithmetic: 0.1 + 0.2 is 0.3. */
export function withoutNoise(value: number): number {
  return Number(value.toPrecision(SURE_DIGITS));
}

/**
 * The zeros that end a number and say nothing. They are looked at from the end and not with `/0+$/`: that
 * expression tries again from each zero and, with many of them before another digit, takes the square of
 * the length. A source may give a figure with thousands of decimals, and each one would take half a second.
 */
export function withoutEndingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end -= 1;
  return digits.slice(0, end);
}

/** A decimal without the zeros that fill it: `1.50` is `1.5`, and `2.00` is `2`. Those of `100` are its own. */
export function withoutPadding(decimal: string): string {
  if (!decimal.includes(".")) return decimal;
  const kept = withoutEndingZeros(decimal);
  return kept.endsWith(".") ? kept.slice(0, -1) : kept;
}
