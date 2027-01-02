/**
 * The ten common types. Each connector translates its source's types to these ten, and everything
 * that comes after (engine, cache, widgets, agent) only knows these.
 *
 * Each type has a single form of travelling, which fits in JSON without losing anything:
 *
 *  Type       | How it travels                                                              |
 *  ---------- | --------------------------------------------------------------------------- |
 *  `text`     | Text.                                                                       |
 *  `integer`  | Number if it fits exactly (up to 2^53 - 1); if not, text with its digits.   |
 *  `decimal`  | Always text, in ordinary notation: `-1234.5600`. It keeps its decimals.     |
 *  `float`    | Number.                                                                     |
 *  `boolean`  | `true` or `false`.                                                          |
 *  `date`     | `YYYY-MM-DD`.                                                               |
 *  `datetime` | `YYYY-MM-DDTHH:mm:ss[.fraction]`, with `Z` at the end if it is an instant.  |
 *  `time`     | `HH:mm:ss[.fraction]`, from `00:00:00` to `24:00:00`, the end of the day.   |
 *  `json`     | A JSON value: object, list, text, number or boolean.                        |
 *  `binary`   | Text in base64.                                                             |
 *
 * Rules that hold for all:
 * - Any type can bring `null`.
 * - A `datetime` with `Z` is an instant (the source knows in which zone it happened) and always
 *   travels in UTC. Without `Z` it is a clock time without zone: it is shown as is, without
 *   converting.
 * - What the type cannot represent arrives as `null`: NaN, infinities, dates outside years 0001 to
 *   9999, numbers of more than a thousand digits and a JSON with more than 64 levels.
 * - A time that does not exist is not one of those: `25:00:00`, `10:61:00` or what goes past
 *   `24:00:00` (`23:59:60.5`) is an error, as in Postgres, and never a null (the team, 21 November
 *   2026).
 * - The fraction of a second carries no trailing zeros, so each instant is written in a single way.
 *
 * `toCommonValue` converts what a source library delivers to that form. If it receives something
 * that does not correspond to the type, it throws an internal error: it is a failure of the
 * connector, not of the data. A time that does not exist throws the same error: a connector that
 * reads from a source with times wider than a day (a duration) declares them as text. The error
 * never includes the value, because it is source data.
 */
import { AppError, withoutEndingZeros } from "@mixto/core";

export const COMMON_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
  "json",
  "binary",
] as const;

export type CommonType = (typeof COMMON_TYPES)[number];

export function isCommonType(value: unknown): value is CommonType {
  return typeof value === "string" && (COMMON_TYPES as readonly string[]).includes(value);
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** How a value of each type travels when it is not null. */
export interface CommonValueByType {
  text: string;
  integer: number | string;
  decimal: string;
  float: number;
  boolean: boolean;
  date: string;
  datetime: string;
  time: string;
  json: JsonValue;
  binary: string;
}

/** A value of a common type, or `null`. */
export type CommonValue<T extends CommonType = CommonType> = CommonValueByType[T] | null;

/** A row: one value per column, in the order of the columns. */
export type Row = readonly CommonValue[];

/** A column of a result or of a catalog resource. */
export interface ColumnInfo {
  /** Name as the source gives it. It can repeat: rows go by position. */
  readonly name: string;
  readonly type: CommonType;
  /** Name of the type in the source, only to show: `numeric(18,4)`. */
  readonly sourceType?: string;
  /** Whether the source says the column admits nulls. Without the data, it is assumed it does. */
  readonly nullable?: boolean;
}

/** Cap of digits of an integer or a decimal. More than that arrives as null. */
export const MAX_NUMBER_DIGITS = 1000;
/** Cap of the exponent on reading scientific notation, so as not to build enormous texts. */
const MAX_EXPONENT = 10_000;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** Forms in which sources write what is not a finite number or date. */
const NON_FINITE = /^[+-]?(?:nan|inf|infinity)$/i;
const INTEGER_TEXT = /^[+-]?\d+$/;
const DECIMAL_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;
// With the point and the digits that follow it in a group apart: with `\d+\.?\d*` the engine splits
// the digits in all the possible ways before saying no, and a long text jams it (ADR 0231).
const FLOAT_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const DATE_TEXT = /^(\d{4,})-(\d{2})-(\d{2})( BC)?$/;
const ZONE = "(Z|z|UTC|[+-]\\d{2}(?::?\\d{2}(?::?\\d{2})?)?)";
const DATETIME_TEXT = new RegExp(
  `^(\\d{4,})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,9}))?)?(?: ?${ZONE})?( BC)?$`,
);
const TIME_TEXT = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;
const BASE64_TEXT = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const CANONICAL_BIG_INTEGER = /^-?[1-9]\d{15,}$/;
const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CANONICAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CANONICAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z?$/;
const CANONICAL_TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?$/;

/** What arrived, without saying the value: the value is source data and does not go in an error. */
function describe(raw: unknown): string {
  if (raw === null) return "null";
  if (typeof raw !== "object") return typeof raw;
  const name = Object.getPrototypeOf(raw)?.constructor?.name;
  return typeof name === "string" && name !== "" ? name : "object";
}

function invalid(type: CommonType, raw: unknown): AppError {
  return new AppError(
    "internal",
    `A connector produced a value that is not a valid ${type} (got ${describe(raw)})`,
    { details: { reason: "invalid_common_value", type } },
  );
}

// ── Numbers ────────────────────────────────────────────────────────────────────────────

function integerFromBigInt(value: bigint): number | string {
  return value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value.toString();
}

/** The first integer that no longer fits in the cap: a 1 followed by `MAX_NUMBER_DIGITS` zeros. */
const DIGIT_LIMIT = 10n ** BigInt(MAX_NUMBER_DIGITS);

/**
 * Says whether an integer fits in the cap of digits. It compares it with the bound instead of
 * writing it out to count: writing an enormous integer is exactly the work the cap avoids.
 */
function withinDigitLimit(value: bigint): boolean {
  return value < DIGIT_LIMIT && value > -DIGIT_LIMIT;
}

function toInteger(raw: unknown): number | string | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    // A number that no longer fits exactly lost digits before arriving: the connector must deliver
    // large integers as text or as bigint.
    if (!Number.isSafeInteger(raw)) throw invalid("integer", raw);
    return raw === 0 ? 0 : raw;
  }
  if (typeof raw === "bigint") return withinDigitLimit(raw) ? integerFromBigInt(raw) : null;
  if (typeof raw === "string") {
    if (NON_FINITE.test(raw)) return null;
    if (!INTEGER_TEXT.test(raw)) throw invalid("integer", raw);
    const digits = raw.replace(/^[+-]/, "");
    if (digits.length > MAX_NUMBER_DIGITS) return null;
    return integerFromBigInt(BigInt(raw.startsWith("+") ? digits : raw));
  }
  throw invalid("integer", raw);
}

/** Takes a decimal in any notation to the ordinary one: sign, digits and point. */
function toDecimal(raw: unknown): string | null {
  if (typeof raw === "bigint") return withinDigitLimit(raw) ? raw.toString() : null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return toDecimal(String(raw));
  }
  if (typeof raw !== "string") throw invalid("decimal", raw);
  if (NON_FINITE.test(raw)) return null;
  const match = DECIMAL_TEXT.exec(raw);
  if (!match) throw invalid("decimal", raw);
  const [, sign = "", whole = "", fraction = "", exponentText] = match;
  const digits = whole + fraction;
  if (digits === "") throw invalid("decimal", raw);
  const exponent = exponentText === undefined ? 0 : Number(exponentText);
  if (Math.abs(exponent) > MAX_EXPONENT) return null;

  // Where the point ends up after applying the exponent.
  const point = whole.length + exponent;
  let integerPart: string;
  let fractionPart: string;
  if (point <= 0) {
    integerPart = "0";
    fractionPart = "0".repeat(-point) + digits;
  } else if (point >= digits.length) {
    integerPart = digits + "0".repeat(point - digits.length);
    fractionPart = "";
  } else {
    integerPart = digits.slice(0, point);
    fractionPart = digits.slice(point);
  }
  integerPart = integerPart.replace(/^0+(?=\d)/, "");
  if (integerPart.length + fractionPart.length > MAX_NUMBER_DIGITS) return null;
  const text = fractionPart === "" ? integerPart : `${integerPart}.${fractionPart}`;
  // Negative zero does not exist.
  const negative = sign === "-" && /[1-9]/.test(text);
  return negative ? `-${text}` : text;
}

function toFloat(raw: unknown): number | null {
  if (typeof raw === "bigint") return toFloat(Number(raw));
  if (typeof raw === "string") {
    if (NON_FINITE.test(raw)) return null;
    if (!FLOAT_TEXT.test(raw)) throw invalid("float", raw);
    return toFloat(Number(raw));
  }
  if (typeof raw !== "number") throw invalid("float", raw);
  if (!Number.isFinite(raw)) return null;
  return raw === 0 ? 0 : raw;
}

// ── Dates and times ─────────────────────────────────────────────────────────────────────

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** A date that exists in the calendar, between years 0001 and 9999. */
function isCalendarDate(year: number, month: number, day: number): boolean {
  return (
    year >= 1 &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

/** The everyday clock time: from 00:00:00 to 23:59:59. */
function isClockTime(hour: number, minute: number, second: number): boolean {
  return hour <= 23 && minute <= 59 && second <= 59;
}

/**
 * What sources (Postgres, ISO 8601) accept besides clock time: `24:00:00`, the end of the day, and
 * second 60, the leap second, which moves to the next minute with its fraction (ADR 0066, 21
 * November 2026). As in Postgres, the written time does not go past `24:00:00`: `24:00:00.5` and
 * `23:59:60.5` are not values, and `12:00:60.5` is (`12:01:00.5`). What does not pass this test
 * (also `25:00:00` or `10:61:00`) is an error, not a null.
 */
function isWrittenClockTime(
  hour: number,
  minute: number,
  second: number,
  fraction: string,
): boolean {
  if (isClockTime(hour, minute, second)) return true;
  if (hour === 24) return minute === 0 && second === 0 && fraction === "";
  if (hour > 23 || minute > 59 || second !== 60) return false;
  // Second 60 of the last minute is the end of the day: with a fraction it would be beyond.
  return fraction === "" || hour < 23 || minute < 59;
}

/** The fraction of a second without trailing zeros, with its point, or empty. */
function fractionOf(digits: string | undefined): string {
  const trimmed = withoutEndingZeros(digits ?? "");
  return trimmed === "" ? "" : `.${trimmed}`;
}

function formatDate(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

function formatTime(hour: number, minute: number, second: number, fraction: string): string {
  return `${pad(hour)}:${pad(minute)}:${pad(second)}${fraction}`;
}

function toDate(raw: unknown): string | null {
  if (typeof raw !== "string") throw invalid("date", raw);
  if (NON_FINITE.test(raw)) return null;
  const match = DATE_TEXT.exec(raw);
  if (!match) throw invalid("date", raw);
  const [, year, month, day, beforeCommonEra] = match;
  if (beforeCommonEra !== undefined) return null;
  const parts = [Number(year), Number(month), Number(day)] as const;
  return isCalendarDate(...parts) ? formatDate(...parts) : null;
}

/** Seconds of difference with UTC that a text like `+02`, `-0430` or `Z` says. */
function offsetSeconds(zone: string): number | null {
  if (zone === "Z" || zone === "z" || zone === "UTC") return 0;
  const digits = zone.slice(1).replace(/:/g, "");
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4) || "0");
  const seconds = Number(digits.slice(4, 6) || "0");
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const total = hours * 3600 + minutes * 60 + seconds;
  return zone.startsWith("-") ? -total : total;
}

/** An instant in UTC, built from a `Date` and the fraction the text brought. */
function formatInstant(instant: Date, fraction: string): string | null {
  const year = instant.getUTCFullYear();
  if (Number.isNaN(year) || year < 1 || year > 9999) return null;
  const date = formatDate(year, instant.getUTCMonth() + 1, instant.getUTCDate());
  const time = formatTime(
    instant.getUTCHours(),
    instant.getUTCMinutes(),
    instant.getUTCSeconds(),
    fraction,
  );
  return `${date}T${time}Z`;
}

function toDatetime(raw: unknown): string | null {
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return formatInstant(raw, fractionOf(pad(raw.getUTCMilliseconds(), 3)));
  }
  if (typeof raw !== "string") throw invalid("datetime", raw);
  if (NON_FINITE.test(raw)) return null;
  const match = DATETIME_TEXT.exec(raw);
  if (!match) throw invalid("datetime", raw);
  const [, y, mo, d, h, mi, s, fractionDigits, zone, beforeCommonEra] = match;
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s ?? "0");
  const fraction = fractionOf(fractionDigits);
  // The time is looked at first, before the date and the year: a time that does not exist is an
  // error even if the rest does not fit either, as in Postgres.
  if (!isWrittenClockTime(hour, minute, second, fraction)) throw invalid("datetime", raw);
  // Astronomical year (1 BC is year 0): the calendar and arithmetic use it as is. There are two
  // ways of writing a year before 0001. With `BC`, like Postgres, the written year starts at 1:
  // there is no year 0 BC. Without `BC`, like ISO 8601, 0000 is already astronomical year 0.
  const writtenYear = Number(y);
  if (beforeCommonEra !== undefined && writtenYear < 1) return null;
  const year = beforeCommonEra !== undefined ? 1 - writtenYear : writtenYear;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  // `24:00:00` and second 60 are not a clock time: `Date` moves them on its own to the start of the
  // next day or minute, which is the same instant.
  const rolls = hour === 24 || second === 60;
  if (zone === undefined) {
    if (!rolls) {
      // A clock time without zone does not move: if its year does not fit, there is nowhere to take
      // it.
      if (year < 1 || year > 9999) return null;
      return `${formatDate(year, month, day)}T${formatTime(hour, minute, second, fraction)}`;
    }
    // The year is looked at after moving to the next day or minute: the end of the last day of year
    // 0 is the start of 0001, and that of 9999 falls in year 10000, which does not fit and arrives
    // null.
    const local = new Date(0);
    local.setUTCFullYear(year, month - 1, day);
    local.setUTCHours(hour, minute, second, 0);
    return formatInstant(local, fraction)?.slice(0, -1) ?? null;
  }
  const offset = offsetSeconds(zone);
  if (offset === null) throw invalid("datetime", raw);
  // With a zone it is an instant: the written year may fall outside 0001 to 9999 and the instant,
  // already in UTC, inside (or the reverse). `setUTCFullYear` avoids a year under 100 being read as
  // of the twentieth century; a year `Date` does not represent gives an invalid date and
  // `formatInstant` rejects it.
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, 0);
  return formatInstant(new Date(instant.getTime() - offset * 1000), fraction);
}

function toTime(raw: unknown): string | null {
  if (typeof raw !== "string") throw invalid("time", raw);
  const match = TIME_TEXT.exec(raw);
  if (!match) throw invalid("time", raw);
  const [, h, mi, s, fractionDigits] = match;
  const fraction = fractionOf(fractionDigits);
  let hour = Number(h);
  let minute = Number(mi);
  let second = Number(s ?? "0");
  if (!isWrittenClockTime(hour, minute, second, fraction)) throw invalid("time", raw);
  // Like Postgres, second 60 moves to the next minute, with its fraction: `23:59:60` is the end of
  // the day.
  if (second === 60) {
    second = 0;
    minute += 1;
    if (minute === 60) {
      minute = 0;
      hour += 1;
    }
  }
  return formatTime(hour, minute, second, fraction);
}

// ── JSON and binary ─────────────────────────────────────────────────────────────────────

const MAX_JSON_DEPTH = 64;

function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth > MAX_JSON_DEPTH) return false;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every((item) => isJsonValue(item, depth + 1));
}

/**
 * Leaves the value as JSON would store it: a plain copy, without anything JSON does not have. A
 * value nested beyond the cap is source data, not a connector failure: it arrives as null.
 */
function toJson(raw: unknown): JsonValue | null {
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch (error) {
    // So nested it cannot even be walked.
    if (error instanceof RangeError) return null;
    throw invalid("json", raw);
  }
  // `JSON.stringify` of a function or of `undefined` does not throw: it returns undefined.
  if (text === undefined) throw invalid("json", raw);
  const value: unknown = JSON.parse(text);
  // What came out of `JSON.parse` can only fail here for passing the cap of levels.
  return isJsonValue(value) ? value : null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return btoa(binary);
}

function toBinary(raw: unknown): string {
  if (raw instanceof Uint8Array) return toBase64(raw);
  if (typeof raw === "string" && BASE64_TEXT.test(raw)) return raw;
  throw invalid("binary", raw);
}

// ── The conversion ──────────────────────────────────────────────────────────────────────

/**
 * Converts what a source library delivers to the single form of its common type.
 *
 * What each type accepts:
 * - `text`: only text. The rest is turned into text by the connector, which knows how.
 * - `integer`: exact integer number, `bigint` or text of digits.
 * - `decimal`: text in ordinary or scientific notation, `bigint` or number.
 * - `float`: number, `bigint` or numeric text.
 * - `boolean`: only `true` or `false`.
 * - `date`: text `YYYY-MM-DD`. It does not accept `Date`: it does not say in which zone the day
 *   falls.
 * - `datetime`: text with date and time, with or without zone, or a `Date` (which is an instant). A
 *   `24:00:00` arrives as the start of the next day and second 60 moves to the next minute, with
 *   its fraction: it is the same instant.
 * - `time`: text `HH:mm[:ss[.fraction]]`. It accepts `24:00:00`, the end of the day, and second 60
 *   moves to the next minute with its fraction (`23:59:60` ends up `24:00:00` and `12:00:60.5`,
 *   `12:01:00.5`), like Postgres.
 * - In both, the written time does not go past `24:00:00`: `24:00:00.5`, `23:59:60.5`, `25:00:00`
 *   or `10:61:00` throw the internal error, like what does not correspond to the type. They do not
 *   arrive null.
 * - `json`: any value JSON can store. A text is a text: it is not interpreted.
 * - `binary`: bytes (`Uint8Array`) or text that already comes in base64.
 */
export function toCommonValue<T extends CommonType>(type: T, raw: unknown): CommonValue<T>;
export function toCommonValue(type: CommonType, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  switch (type) {
    case "text":
      if (typeof raw !== "string") throw invalid(type, raw);
      return raw;
    case "integer":
      return toInteger(raw);
    case "decimal":
      return toDecimal(raw);
    case "float":
      return toFloat(raw);
    case "boolean":
      if (typeof raw !== "boolean") throw invalid(type, raw);
      return raw;
    case "date":
      return toDate(raw);
    case "datetime":
      return toDatetime(raw);
    case "time":
      return toTime(raw);
    case "json":
      return toJson(raw);
    case "binary":
      return toBinary(raw);
  }
}

function matchesCalendar(match: RegExpExecArray | null): boolean {
  if (!match) return false;
  return isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** It carries no trailing zeros: the fraction is written in a single way. */
function isTrimmedFraction(digits: string | undefined): boolean {
  return digits === undefined || !digits.endsWith("0");
}

/** Says whether a value already has the single form of its type. It converts nothing. */
export function isCommonValue<T extends CommonType>(
  type: T,
  value: unknown,
): value is CommonValue<T> {
  if (value === null) return true;
  switch (type) {
    case "text":
      return typeof value === "string";
    case "integer":
      if (typeof value === "number") return Number.isSafeInteger(value) && !Object.is(value, -0);
      if (typeof value !== "string" || !CANONICAL_BIG_INTEGER.test(value)) return false;
      if (value.replace("-", "").length > MAX_NUMBER_DIGITS) return false;
      // Only what does not fit exactly in a number travels as text.
      return typeof integerFromBigInt(BigInt(value)) === "string";
    case "decimal":
      return (
        typeof value === "string" &&
        CANONICAL_DECIMAL.test(value) &&
        value.replace(/[-.]/g, "").length <= MAX_NUMBER_DIGITS &&
        (!value.startsWith("-") || /[1-9]/.test(value))
      );
    case "float":
      return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return typeof value === "string" && matchesCalendar(CANONICAL_DATE.exec(value));
    case "datetime": {
      if (typeof value !== "string") return false;
      const match = CANONICAL_DATETIME.exec(value);
      return (
        matchesCalendar(match) &&
        isClockTime(Number(match?.[4]), Number(match?.[5]), Number(match?.[6])) &&
        isTrimmedFraction(match?.[7])
      );
    }
    case "time": {
      if (typeof value !== "string") return false;
      if (value === "24:00:00") return true;
      const match = CANONICAL_TIME.exec(value);
      return (
        match !== null &&
        isClockTime(Number(match[1]), Number(match[2]), Number(match[3])) &&
        isTrimmedFraction(match[4])
      );
    }
    case "json":
      return isJsonValue(value);
    case "binary":
      return typeof value === "string" && BASE64_TEXT.test(value);
    default:
      return false;
  }
}

/**
 * Builds the function that converts a raw source row to a row of common types, according to the
 * result columns. It is the short way to meet the contract from a connector.
 */
export function createRowEncoder(columns: readonly ColumnInfo[]): (raw: readonly unknown[]) => Row {
  const types = columns.map((column) => column.type);
  return (raw) => {
    if (raw.length !== types.length) {
      throw new AppError(
        "internal",
        `A connector produced a row with ${raw.length} values for ${types.length} columns`,
        { details: { reason: "invalid_row" } },
      );
    }
    return types.map((type, index) => toCommonValue(type, raw[index]));
  };
}

// ── For the connectors ────────────────────────────────────────────────────────────────

/**
 * A 4-byte number (`FLOAT` in MySQL, `real` in SQL Server) arrives widened to 8: 1.1 would be
 * 1.100000023841858. The number with the fewest digits that is again the same 4-byte one is
 * delivered.
 */
export function shortestFloat32(value: number): number {
  for (let digits = 1; digits <= 9; digits += 1) {
    const candidate = Number(value.toPrecision(digits));
    if (Math.fround(candidate) === value) return candidate;
  }
  return value;
}

// ── For whoever reads the values ─────────────────────────────────────────────────────────

/** An exact `integer`, whether it comes as a number or as text. */
export function integerToBigInt(value: number | string): bigint {
  return BigInt(value);
}

/**
 * An `integer` as a number. If it does not fit exactly, the closest comes out: it serves for
 * drawing.
 */
export function integerToNumber(value: number | string): number {
  return Number(value);
}

/** A `decimal` as a number. It may lose digits: it serves for drawing, not for adding up money. */
export function decimalToNumber(value: string): number {
  return Number(value);
}

/** Says whether a `datetime` is an instant (in UTC) or a clock time without zone. */
export function isInstant(datetime: string): boolean {
  return datetime.endsWith("Z");
}
