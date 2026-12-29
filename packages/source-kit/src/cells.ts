/**
 * From text to values with a type: the column names, which type each one has and how each value is
 * read.
 *
 * Types are inferred looking at all the values of the column, not a sample: that way one that
 * appears in row one million does not break the load afterwards. `float`, `json` and `binary` are
 * left out on purpose: a text that looks like a number is kept exact (`decimal`), and the rest is
 * chosen by a person.
 *
 * What is inferred, in this order and only if all the values of the column meet it:
 * - `boolean`: `true` or `false`, regardless of case.
 * - `integer`: up to 18 digits, without leading zeros (a code like `007` is text).
 * - `decimal`: with a decimal point or comma, without leading zeros in the integer part.
 * - `date`: `YYYY-MM-DD`, and also `31/12/2026` or `12/31/2026` (with `/`, `-` or `.`) if the order
 *   is known.
 * - `datetime`: `YYYY-MM-DD HH:mm[:ss[.fraction]]` with `T` or space, with zone (instant) or
 *   without it (mixing both forms in a column leaves it as text), and the dates above with their
 *   time.
 * - `time`: `HH:mm[:ss[.fraction]]`.
 * - `text`: everything else, and a column that brings no value.
 *
 * **The decimal mark and the order of dates are not assumed** (ADR 0224). In automatic they come
 * from the values: those of the column and, if it alone is not enough, those of the rest of the
 * file, which writes everything the same. If nothing says it (`1.234` may be one thousand two
 * hundred thirty-four; `03/04/2026`, March or April), the column stays as text.
 *
 * An empty value (without quotes, or the text chosen as empty) is null in any type. In quotes and
 * empty it is an empty text in `text` and `binary`, and null in the rest.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type Row,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { type Cell, MAX_CELL_CHARS, MAX_ROW_CHARS } from "./limits";

/** The longest a column name may be in the store, in UTF-8 bytes. */
const MAX_NAME_BYTES = 63;

// ── Names ────────────────────────────────────────────────────────────────────────────

// Control characters and line separators: they are not seen and cannot be written in a query.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/gu;

/** Cuts a text to at most `max` bytes without splitting a character. */
function clipBytes(text: string, max: number): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  let out = "";
  let size = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(char, "utf8");
    if (size + bytes > max) break;
    out += char;
    size += bytes;
  }
  return out;
}

/**
 * The names of the columns of a header row. They are cleaned so that they serve in the store:
 * without control characters, without spaces at the edges, at most 63 bytes, and the empty and
 * repeated ones receive a name of their own (`column_3`, `ventas_2`).
 */
export function columnNames(header: readonly Cell[], width: number): string[] {
  const used = new Set<string>();
  const names: string[] = [];
  for (let index = 0; index < width; index += 1) {
    let name = clipBytes((header[index] ?? "").replace(CONTROL, " ").trim(), MAX_NAME_BYTES);
    if (name === "") name = `column_${index + 1}`;
    if (used.has(name)) {
      for (let n = 2; ; n += 1) {
        const suffix = `_${n}`;
        const candidate = `${clipBytes(name, MAX_NAME_BYTES - suffix.length)}${suffix}`;
        if (!used.has(candidate)) {
          name = candidate;
          break;
        }
      }
    }
    used.add(name);
    names.push(name);
  }
  return names;
}

// ── How numbers and dates are written ──────────────────────────────────────────

export type DecimalMark = "point" | "comma";
export type DayOrder = "dmy" | "mdy";

export interface CellOptions {
  /**
   * The decimal mark. `canonical` is how a program writes: a point and no thousands separator.
   * `plain` is the same chosen by a person (or kept from an old load), and the error says so. With
   * `point` or `comma` the other mark separates thousands. With `auto` the values say it.
   */
  readonly decimalSeparator: "canonical" | "plain" | "auto" | DecimalMark;
  /**
   * The order of a date like `31/12/2026`. Without it (or with `iso`) only `YYYY-MM-DD` is read.
   */
  readonly dateOrder?: "iso" | "auto" | DayOrder;
  /** A value written exactly like this is read as empty. */
  readonly nullText: string | null;
}

/** How a column is read. `null`: the file does not say it, and it is not guessed. */
export interface ColumnReading {
  readonly mark: "canonical" | DecimalMark | null;
  readonly order: "iso" | DayOrder | null;
}

/** Which marks and which orders some column of the file showed without doubt. */
export interface Evidence {
  readonly point: boolean;
  readonly comma: boolean;
  readonly dmy: boolean;
  readonly mdy: boolean;
}

/**
 * What the file says when the columns alone are not enough: nothing, if they contradict each other.
 */
function only<T>(first: T, hasFirst: boolean, second: T, hasSecond: boolean): T | null {
  if (hasFirst === hasSecond) return null;
  return hasFirst ? first : second;
}

/** A number with a thousands separator: groups of three, without a leading zero. */
const GROUPED: Record<DecimalMark, RegExp> = {
  point: /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/,
  comma: /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/,
};
const SEPARATOR = /[.,]/;

/** A number as `toCommonValue` understands it, or `null` if it is not written as a number. */
function numberText(text: string, mark: ColumnReading["mark"]): string | null {
  if (mark === "canonical") return text;
  if (mark === null) return SEPARATOR.test(text) ? null : text;
  const thousands = mark === "point" ? "," : ".";
  let plain = text;
  if (plain.includes(thousands)) {
    if (!GROUPED[mark].test(plain)) return null;
    plain = plain.replaceAll(thousands, "");
  }
  return mark === "comma" ? plain.replace(",", ".") : plain;
}

/** Day, month and year (or month, day and year), with or without a clock time. */
const WRITTEN_DATE =
  /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[ T](\d{1,2})(:\d{2}(?::\d{2}(?:\.\d{1,9})?)?))?$/;

/** The date written as `YYYY-MM-DD`, with its time; `null` if the text does not have that shape. */
function isoOf(text: string, order: DayOrder): string | null {
  const match = WRITTEN_DATE.exec(text);
  if (match === null) return null;
  const [, first = "", , second = "", year = "", hour, rest = ""] = match;
  const [day, month] = order === "dmy" ? [first, second] : [second, first];
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return hour === undefined ? date : `${date}T${hour.padStart(2, "0")}${rest}`;
}

/** The text of a date as `toCommonValue` understands it; what cannot be read stays the same. */
function dateText(text: string, order: ColumnReading["order"]): string {
  if (order === "iso") return text;
  if (order !== null) return isoOf(text, order) ?? text;
  // Without knowing the order only what reads the same both ways is good (`05/05/2026`).
  const dmy = isoOf(text, "dmy");
  return dmy !== null && dmy === isoOf(text, "mdy") ? dmy : text;
}

// ── Types ──────────────────────────────────────────────────────────────────────────────

const BOOLEAN = /^(?:true|false)$/i;
const INTEGER = /^-?(?:0|[1-9]\d{0,17})$/;
const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:(Z|z)|[+-]\d{2}(?::?\d{2})?)?$/;
const TIME = /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/;

const MAYBE_BOOLEAN = 1;
const MAYBE_INTEGER = 2;
const MAYBE_DECIMAL = 4;
const MAYBE_DATE = 8;
const MAYBE_DATETIME = 16;
const MAYBE_TIME = 32;

/** Up to this length and without an exponent, a well written number always fits as a decimal. */
const SURELY_DECIMAL_CHARS = 100;

/** Says whether `toCommonValue` accepts the text as that type and does not lose the value. */
function fits(type: "decimal" | "date" | "datetime" | "time", text: string): boolean {
  try {
    return toCommonValue(type, text) !== null;
  } catch {
    return false;
  }
}

/** What a column can still be, with each possible mark and order. */
interface Seen {
  plain: number;
  /** The number bits with each mark of `marks`. */
  readonly numbers: number[];
  /** The date bits with each order of `orders`. */
  readonly dates: number[];
  seen: boolean;
  zoned: boolean;
  clock: boolean;
  /** Some value has a point or a comma: the mark changes what is read. */
  separated: boolean;
  /** With each mark of `marks`, whether some value showed that mark acting as the decimal one. */
  readonly fraction: boolean[];
  /** Some date reads differently depending on the order. */
  mixed: boolean;
}

/**
 * It goes seeing the values of each column and at the end says what type it is and how it is read.
 * It keeps only what is still possible: it does not remember the values.
 */
export function createTypeInferrer(width: number, options: CellOptions) {
  const marks: readonly ("canonical" | DecimalMark)[] =
    options.decimalSeparator === "auto" ? ["point", "comma"] : [markOf(options.decimalSeparator)];
  const orders: readonly ("iso" | DayOrder)[] =
    options.dateOrder === "auto" ? ["dmy", "mdy"] : [options.dateOrder ?? "iso"];
  const columns: Seen[] = Array.from({ length: width }, () => ({
    plain: MAYBE_BOOLEAN | MAYBE_TIME,
    numbers: marks.map(() => MAYBE_INTEGER | MAYBE_DECIMAL),
    dates: orders.map(() => MAYBE_DATE | MAYBE_DATETIME),
    seen: false,
    zoned: false,
    clock: false,
    separated: false,
    fraction: marks.map(() => false),
    mixed: false,
  }));

  function numberBits(still: number, cell: string, mark: "canonical" | DecimalMark): number {
    const number = numberText(cell, mark);
    if (number === null) return 0;
    let bits = still;
    if (bits & MAYBE_INTEGER && !INTEGER.test(number)) bits &= ~MAYBE_INTEGER;
    if (bits & MAYBE_DECIMAL) {
      if (!DECIMAL.test(number)) {
        bits &= ~MAYBE_DECIMAL;
      } else if (
        (number.length > SURELY_DECIMAL_CHARS || /[eE]/.test(number)) &&
        !fits("decimal", number)
      ) {
        // Well written, but with more digits than a decimal keeps (or an exponent that would give
        // them): it could not be read as a decimal, and the load would fail afterwards.
        bits &= ~MAYBE_DECIMAL;
      }
    }
    return bits;
  }

  function dateBits(column: Seen, still: number, cell: string, order: "iso" | DayOrder): number {
    const text = dateText(cell, order);
    let bits = still;
    if (bits & MAYBE_DATE && !(DATE.test(text) && fits("date", text))) bits &= ~MAYBE_DATE;
    if (bits & MAYBE_DATETIME) {
      if (!DATETIME.test(text) || !fits("datetime", text)) {
        bits &= ~MAYBE_DATETIME;
      } else if (/[Zz]|[+-]\d{2}(?::?\d{2})?$/.test(text.slice(10))) {
        column.zoned = true;
      } else {
        column.clock = true;
      }
    }
    return bits;
  }

  function observeCell(column: Seen, cell: string): void {
    column.seen = true;
    if (column.plain & MAYBE_BOOLEAN && !BOOLEAN.test(cell)) column.plain &= ~MAYBE_BOOLEAN;
    if (column.plain & MAYBE_TIME && !(TIME.test(cell) && fits("time", cell))) {
      column.plain &= ~MAYBE_TIME;
    }
    column.separated ||= SEPARATOR.test(cell);
    marks.forEach((mark, i) => {
      const still = column.numbers[i] ?? 0;
      if (still === 0) return;
      column.numbers[i] = numberBits(still, cell, mark);
      // `numberText` leaves the decimal mark as a point, and removes the thousands one.
      column.fraction[i] ||= numberText(cell, mark)?.includes(".") === true;
    });
    orders.forEach((order, i) => {
      const still = column.dates[i] ?? 0;
      if (still !== 0) column.dates[i] = dateBits(column, still, cell, order);
    });
    if (orders.length > 1 && !column.mixed) {
      column.mixed = isoOf(cell, "dmy") !== isoOf(cell, "mdy");
    }
  }

  /** The column is only read with the first of two options (`true`) or only with the second. */
  const onlyWith = (bits: readonly number[], index: number): boolean =>
    bits.length > 1 && bits[index] !== 0 && bits[1 - index] === 0;

  /**
   * For the other columns only a mark seen acting as the decimal one counts (`12,5`). Grouping by
   * threes says nothing about them: accounts and addresses are also written that way (`1.101.001`,
   * `192.168.100.200`), and because of one of those a `1.125` would be read one thousand one
   * hundred twenty-five.
   */
  function evidence(): Evidence {
    const said = (mark: 0 | 1) => (c: Seen) =>
      c.fraction[mark] === true && onlyWith(c.numbers, mark);
    return {
      point: columns.some(said(0)),
      comma: columns.some(said(1)),
      dmy: columns.some((c) => onlyWith(c.dates, 0)),
      mdy: columns.some((c) => onlyWith(c.dates, 1)),
    };
  }

  /** The type of a column and what it is read with, knowing what the rest of the file says. */
  function read(column: Seen, file: Evidence): { type: CommonType; reading: ColumnReading } {
    /** Which of the options holds: the only one that serves, or the one the file says. */
    function choose(bits: readonly number[], ambiguous: boolean, said: number | null) {
      if (bits.length === 1) return 0;
      const viable = [0, 1].filter((i) => bits[i] !== 0);
      if (viable.length === 1) return viable[0] ?? null;
      // Both serve and read the same: it does not matter which.
      if (viable.length === 2 && !ambiguous) return 0;
      return said;
    }
    const mark = choose(column.numbers, column.separated, only(0, file.point, 1, file.comma));
    const order = choose(column.dates, column.mixed, only(0, file.dmy, 1, file.mdy));
    const still =
      column.plain |
      (mark === null ? 0 : (column.numbers[mark] ?? 0)) |
      (order === null ? 0 : (column.dates[order] ?? 0));
    const type = ((): CommonType => {
      if (!column.seen) return "text";
      if (still & MAYBE_BOOLEAN) return "boolean";
      if (still & MAYBE_INTEGER) return "integer";
      if (still & MAYBE_DECIMAL) return "decimal";
      if (still & MAYBE_DATE) return "date";
      // A column with instants and clock times at once is not of a single type.
      if (still & MAYBE_DATETIME && !(column.zoned && column.clock)) return "datetime";
      if (still & MAYBE_TIME) return "time";
      return "text";
    })();
    return {
      type,
      reading: {
        mark: mark === null ? null : (marks[mark] ?? null),
        order: order === null ? null : (orders[order] ?? null),
      },
    };
  }

  return {
    /** Looks at a data row. */
    observe(row: readonly Cell[]): void {
      columns.forEach((column, index) => {
        const cell = row[index];
        if (cell === undefined || cell === null || cell === "" || cell === options.nullText) return;
        observeCell(column, cell);
      });
    },

    evidence,

    /**
     * The type of each column and how it is read, with what has been seen so far. `file`: what the
     * whole file says, if the columns are looked at in more than one reader.
     */
    resolve(file: Evidence = evidence()) {
      const all = columns.map((column) => read(column, file));
      return { types: all.map((c) => c.type), readings: all.map((c) => c.reading) };
    },
  };
}

// ── Values ────────────────────────────────────────────────────────────────────────────

/** What `toCommonValue` returns as null because the value is not finite, not because it fails. */
const NON_FINITE = /^[+-]?(?:nan|inf|infinity)$/i;
const SAFE_INTEGER = /^-?(?:0|[1-9]\d{0,14})$/;
const BOOLEAN_WORDS = new Map<string, boolean>([
  ["true", true],
  ["false", false],
  ["1", true],
  ["0", false],
  ["yes", true],
  ["no", false],
]);

function unreadable(): SourceError {
  return new SourceError("configuration", "A value does not fit the type chosen for its column");
}

function convert(type: CommonType, cell: string, reading: ColumnReading): CommonValue {
  switch (type) {
    case "text":
      return cell;
    case "integer": {
      if (SAFE_INTEGER.test(cell)) return Number(cell) + 0;
      const text = numberText(cell, reading.mark);
      return text === null ? fail() : toCommonValue("integer", text);
    }
    case "decimal":
    case "float": {
      const text = numberText(cell, reading.mark);
      return text === null ? fail() : toCommonValue(type, text);
    }
    case "boolean": {
      const value = BOOLEAN_WORDS.get(cell.toLowerCase());
      return value === undefined ? fail() : value;
    }
    case "json":
      return toCommonValue("json", JSON.parse(cell));
    case "date":
    case "datetime":
      return toCommonValue(type, dateText(cell, reading.order));
    default:
      return toCommonValue(type, cell);
  }
}

function fail(): never {
  throw unreadable();
}

// ── How much an already converted value weighs ─────────────────────────────────────────

/** The most a written number takes up (`-1.7976931348623157e+308`). */
export const NUMBER_CHARS = 24;
/** What a written boolean takes up (`false`). */
export const BOOLEAN_CHARS = 5;

/**
 * How much an already converted value weighs, in characters: what it takes up as it travels. A
 * text, a decimal, a date or a large integer weigh their length; a number and a boolean, a fixed
 * weight; and a JSON, the length of its text. It is what decides when a batch is cut, not the raw
 * text of the file: a conversion can give a much longer value than the cell (a decimal `1e999` is a
 * thousand digits).
 */
export function valueChars(value: CommonValue): number {
  if (value === null) return 0;
  switch (typeof value) {
    case "string":
      return value.length;
    case "number":
      return NUMBER_CHARS;
    case "boolean":
      return BOOLEAN_CHARS;
    default:
      return JSON.stringify(value).length;
  }
}

/** An already converted row and what it weighs, in characters. */
export interface ConvertedRow {
  readonly values: Row;
  readonly chars: number;
}

/** What a number is read with when the mark is chosen. */
function markOf(chosen: "canonical" | "plain" | DecimalMark): "canonical" | DecimalMark {
  return chosen === "plain" ? "canonical" : chosen;
}

/** What a column is read with when only what was chosen is known. */
function chosenReading(options: CellOptions): ColumnReading {
  const { decimalSeparator, dateOrder = "iso" } = options;
  return {
    mark: decimalSeparator === "auto" ? null : markOf(decimalSeparator),
    order: dateOrder === "auto" ? null : dateOrder,
  };
}

/**
 * What the file still needs to know, if that is why the value could not be read. It never carries
 * the value.
 */
function missingHint(
  type: CommonType,
  cell: string,
  reading: ColumnReading,
  options: CellOptions,
): string {
  const numeric = ["integer", "decimal", "float"].includes(type);
  const dated = type === "date" || type === "datetime";
  if (options.decimalSeparator === "plain" && numeric && cell.includes(",")) {
    return ": numbers are read with a point and no thousands separator, choose the decimal mark";
  }
  if (options.dateOrder === "iso" && dated && WRITTEN_DATE.test(cell)) {
    return ": only year-month-day dates are read, choose the date order";
  }
  if (reading.mark === null && numeric) {
    return SEPARATOR.test(cell)
      ? ": the file does not say if the point or the comma marks decimals, choose it"
      : "";
  }
  if (reading.order === null && dated) {
    return WRITTEN_DATE.test(cell)
      ? ": the file does not say if dates start with the day or the month, choose it"
      : "";
  }
  return "";
}

/**
 * Converts text rows into value rows, with a type per column, and says how much each converted row
 * weighs. A value that does not fit in its column's type is a `configuration` error: it is fixed by
 * choosing another type. The same error comes out if the converted value weighs more than
 * `MAX_CELL_CHARS`: no conversion gives a value without a cap. And a row that once converted weighs
 * more than `MAX_ROW_CHARS` is not read either: the reader bounds the row as it comes in the file,
 * but a conversion can make it grow. The error message names the row and the column, never the
 * value.
 */
export function createRowConverter(
  columns: readonly ColumnInfo[],
  options: CellOptions,
  /** How each column is read, if it was found out by looking at the file. */
  readings?: readonly ColumnReading[],
): (row: readonly Cell[], rowNumber: number) => ConvertedRow {
  const width = columns.length;
  const chosen = chosenReading(options);
  const types = columns.map((column) => column.type);
  return (row, rowNumber) => {
    if (row.length > width) {
      for (let index = width; index < row.length; index += 1) {
        const extra = row[index];
        if (extra !== null && extra !== undefined && extra !== "") {
          throw new SourceError("configuration", "A row has more values than the first row", {
            sourceMessage: `row ${rowNumber} has ${row.length} values, and the first row has ${width}`,
          });
        }
      }
    }
    const values: CommonValue[] = new Array<CommonValue>(width);
    let chars = 0;
    for (let index = 0; index < width; index += 1) {
      const type = types[index] ?? "text";
      const cell = row[index] ?? null;
      if (cell === null || (options.nullText !== null && cell === options.nullText)) {
        values[index] = null;
        continue;
      }
      if (cell === "") {
        values[index] = type === "text" || type === "binary" ? "" : null;
        continue;
      }
      const reading = readings?.[index] ?? chosen;
      try {
        const value = convert(type, cell, reading);
        // A value that exists and comes out null would be lost: only `NaN` and infinities are
        // really null.
        if (value === null && !NON_FINITE.test(cell)) throw unreadable();
        const weight = valueChars(value);
        if (weight > MAX_CELL_CHARS) throw unreadable();
        chars += weight;
        values[index] = value;
      } catch {
        // What the conversion throws may bring the value: the error here does not carry it.
        throw new SourceError("configuration", unreadable().message, {
          sourceMessage: `row ${rowNumber}, column "${columns[index]?.name ?? index + 1}" cannot be read as ${type}${missingHint(type, cell, reading, options)}`,
        });
      }
      // It is looked at value by value: there is no need to convert the whole row to know it does
      // not fit.
      if (chars > MAX_ROW_CHARS) {
        throw new SourceError("configuration", "A row is longer than allowed", {
          sourceMessage: `row ${rowNumber} is longer than ${MAX_ROW_CHARS} characters once its values are read`,
        });
      }
    }
    return { values, chars };
  };
}
