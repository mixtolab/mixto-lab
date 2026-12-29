/**
 * From the JSON response to rows with typed columns.
 *
 * - `parseJson` reads the response without losing large integers: an integer that does not fit
 *   exactly in a number arrives as `UnsafeInteger`, with its digits. Before that it counts its
 *   values: reading a response takes up much more memory than its bytes, and what bounds it is how
 *   many values it brings.
 * - `recordsAt` finds the list of records inside the response.
 * - `planColumns` decides the columns with the records of the first page: it flattens nested
 *   objects (`customer.name`), and gives each column the type its values bring, or the one the
 *   person corrected.
 * - `encodeRecord` builds a row with that plan. A column that was not on the first page is not in
 *   the plan, and its value is discarded; a value that does not fit the type of its column is an
 *   error, not a null value or a silent cut. The same for a field that changes shape: an object
 *   that becomes a single value, or the reverse.
 */

import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  isCommonType,
  type Row,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";

/** Cap of columns of a resource. More than that is almost always a badly chosen record. */
export const MAX_COLUMNS = 500;

/**
 * Cap of values of a response, counted before reading it. A 15 MB response made of empty objects
 * took up more than a gigabyte while being read; at the cap, about 150 MB in the worst case
 * (measured with empty objects and large integers), and about 35 MB without large integers.
 */
export const MAX_ANSWER_VALUES = 1_000_000;

/** An integer of the response that does not fit exactly in a number. */
export class UnsafeInteger {
  constructor(readonly digits: string) {}

  /** What it would be worth if it had been read as a number: the same any reader would lose. */
  toJSON(): number {
    return Number(this.digits);
  }
}

type Reviver = (
  this: unknown,
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;

const INTEGER_SOURCE = /^-?\d+$/;
/**
 * Every integer of fewer than 16 digits fits exactly in a number: without such a run, there are no
 * large ones.
 */
const LONG_DIGITS = /\d{16}/;

const reviver: Reviver = (_key, value, context) => {
  if (
    typeof value === "number" &&
    !Number.isSafeInteger(value) &&
    context?.source !== undefined &&
    INTEGER_SOURCE.test(context.source)
  ) {
    return new UnsafeInteger(context.source);
  }
  return value;
};

/**
 * How many values a JSON text brings, counted roughly: each object, each list and each comma
 * outside a text. It stops counting on passing `max`.
 */
function countValues(text: string, max: number): number {
  let count = 1;
  let inText = false;
  for (let at = 0; at < text.length && count <= max; at += 1) {
    const code = text.charCodeAt(at);
    if (inText) {
      // A backslash escapes what follows, also a quote.
      if (code === 0x5c) at += 1;
      else if (code === 0x22) inText = false;
    } else if (code === 0x22) {
      inText = true;
    } else if (code === 0x2c || code === 0x5b || code === 0x7b) {
      count += 1;
    }
  }
  return count;
}

/** Reads the response as JSON. An empty body is `null`. */
export function parseJson(text: string, maxValues = MAX_ANSWER_VALUES): unknown {
  if (text.trim() === "") return null;
  if (countValues(text, maxValues) > maxValues) {
    throw new SourceError("limit_exceeded", "The answer has too many values", {
      sourceMessage: `the answer has more than ${maxValues} values`,
    });
  }
  try {
    // Checking each value triples the memory on reading: it is only done if there may be large
    // integers.
    return LONG_DIGITS.test(text) ? JSON.parse(text, reviver) : JSON.parse(text);
  } catch {
    // The error of `JSON.parse` repeats a piece of the response: it is not stored.
    throw new SourceError("configuration", "The service did not answer JSON");
  }
}

export type PlainObject = Record<string, unknown>;

export function isPlainObject(value: unknown): value is PlainObject {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof UnsafeInteger)
  );
}

function notFound(): SourceError {
  return new SourceError("configuration", "The records are not where the options say");
}

/** What there is in a response following these keys, or `undefined` if the path does not exist. */
export function valueAt(root: unknown, keys: readonly string[]): unknown {
  let current: unknown = root;
  for (const key of keys) {
    if (Array.isArray(current)) {
      const at = /^\d+$/.test(key) ? Number(key) : -1;
      current = current[at];
    } else if (isPlainObject(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      return undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

/**
 * The list of records of a response. A path that does not exist, or that does not lead to a list,
 * is a configuration error; a `null` in the path is an empty list. Each record has to be an object.
 */
export function recordsAt(root: unknown, keys: readonly string[]): PlainObject[] {
  if (root === null) return [];
  const found = keys.length === 0 ? root : valueAt(root, keys);
  if (found === null) return [];
  if (!Array.isArray(found)) throw notFound();
  const records: PlainObject[] = [];
  for (const record of found) {
    if (!isPlainObject(record)) {
      throw new SourceError("configuration", "Each record must be an object");
    }
    records.push(record);
  }
  return records;
}

// ── Flatten ────────────────────────────────────────────────────────────────────────────

/**
 * The values of a record, one per column. A nested object is flattened down to `depth` levels, with
 * the name of each key joined by dots. What is in `whole` is not flattened (a column the person
 * asked for as a single value, or that was a single value on the first page), nor an empty object
 * nor a list. If `nested` is passed, the names of the flattened objects are noted there.
 */
export function flattenRecord(
  record: PlainObject,
  depth: number,
  whole: ReadonlySet<string>,
  nested?: Set<string>,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (prefix: string | null, object: PlainObject, level: number): void => {
    for (const [key, value] of Object.entries(object)) {
      const name = prefix === null ? key : `${prefix}.${key}`;
      if (
        level < depth &&
        isPlainObject(value) &&
        Object.keys(value).length > 0 &&
        !whole.has(name)
      ) {
        nested?.add(name);
        walk(name, value, level + 1);
        continue;
      }
      if (out.has(name)) {
        throw new SourceError("configuration", "Two fields of a record end up as the same column");
      }
      out.set(name, value);
    }
  };
  walk(null, record, 0);
  return out;
}

// ── Types ──────────────────────────────────────────────────────────────────────────────

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_TEXT =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

type Kind = "boolean" | "integer" | "float" | "date" | "datetime" | "text" | "json";
/**
 * What is seen in a column besides its type: a text shaped like a date that names one that does not
 * exist (`0000-00-00`), and an empty object or list, which are JSON except where the field is an
 * object flattened into columns.
 */
type Seen = Kind | "unreal_date" | "unreal_datetime" | "empty";

/** Whether a text shaped like a date names one that exists. */
function isRealMoment(type: "date" | "datetime", value: string): boolean {
  try {
    return toCommonValue(type, value) !== null;
  } catch {
    return false;
  }
}

function kindOf(value: unknown): Seen | null {
  if (value === null || value === undefined) return null;
  if (isEmptyValue(value)) return "empty";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isSafeInteger(value) ? "integer" : "float";
  if (value instanceof UnsafeInteger) return "integer";
  if (typeof value === "string") {
    if (DATE_TEXT.test(value)) return isRealMoment("date", value) ? "date" : "unreal_date";
    if (DATETIME_TEXT.test(value)) {
      return isRealMoment("datetime", value) ? "datetime" : "unreal_datetime";
    }
    return "text";
  }
  return "json";
}

/**
 * The type that covers everything seen in a column: the same one if all agree, float if integers
 * and floats are mixed, JSON if there are objects or lists, and text in any other case. A date that
 * does not exist says nothing in a column of dates of its same shape (it arrives null, like
 * everything the type cannot represent); in any other, it is text. A time that does not exist
 * (`25:00:00`, `23:59:60.5`) counts the same when choosing the type, but in a date column it does
 * not arrive null: the read fails with an error that names the column (ADR 0066, point 10).
 */
function unify(seen: ReadonlySet<Seen>): CommonType {
  const kinds = new Set<Kind>();
  for (const kind of seen) {
    if (kind === "unreal_date") kinds.add(seen.has("date") ? "date" : "text");
    else if (kind === "unreal_datetime") kinds.add(seen.has("datetime") ? "datetime" : "text");
    else if (kind === "empty") kinds.add("json");
    else kinds.add(kind);
  }
  const [only] = kinds;
  if (kinds.size === 0) return "text";
  if (kinds.size === 1 && only !== undefined) return only;
  if (kinds.has("json")) return "json";
  if (kinds.size === 2 && kinds.has("integer") && kinds.has("float")) return "float";
  return "text";
}

/** A record read with the column plan of its resource. */
export interface ColumnPlan {
  readonly columns: readonly ColumnInfo[];
  readonly depth: number;
  /**
   * The columns that are read whole, without flattening: the corrected ones and those that were a
   * single value on the first page. An object that arrives there later is read with the type of the
   * column.
   */
  readonly whole: ReadonlySet<string>;
  /** The fields that on the first page were always objects and were flattened into columns. */
  readonly nested: ReadonlySet<string>;
}

export type TypeOverrides = Readonly<Record<string, CommonType>>;

/**
 * The columns of a resource from the records of its first page. They go in the order in which they
 * appear. A corrected column that does not appear on that page is added anyway, at the end, with
 * the requested type: that way a field that only some page brings is also picked up.
 */
export function planColumns(
  records: readonly PlainObject[],
  depth: number,
  overrides: TypeOverrides,
): ColumnPlan {
  const corrected = new Set(Object.keys(overrides));
  const nested = new Set<string>();
  const seen = new Map<string, Set<Seen>>();
  for (const record of records) {
    for (const [name, value] of flattenRecord(record, depth, corrected, nested)) {
      let kinds = seen.get(name);
      if (!kinds) {
        kinds = new Set();
        seen.set(name, kinds);
        if (seen.size > MAX_COLUMNS) {
          throw new SourceError("limit_exceeded", "The records have too many columns");
        }
      }
      const kind = kindOf(value);
      if (kind !== null) kinds.add(kind);
    }
  }
  const columns: ColumnInfo[] = [];
  for (const [name, kinds] of seen) {
    // An object that in some record comes null or empty already has its columns: that does not add
    // another.
    if (nested.has(name) && [...kinds].every((kind) => kind === "empty")) continue;
    const wanted = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
    columns.push({ name, type: wanted ?? unify(kinds) });
  }
  for (const [name, type] of Object.entries(overrides)) {
    if (!seen.has(name)) columns.push({ name, type });
  }
  if (columns.length > MAX_COLUMNS) {
    throw new SourceError("limit_exceeded", "The records have too many columns");
  }
  // A field that on the first page was sometimes an object and sometimes a single value is a column
  // and is still flattened: both cases already have somewhere to go.
  const whole = new Set(corrected);
  const names = new Set(columns.map((column) => column.name));
  for (const name of names) if (!nested.has(name)) whole.add(name);
  const onlyObjects = new Set([...nested].filter((name) => !names.has(name)));
  return { columns, depth, whole, nested: onlyObjects };
}

/** The corrected types that arrive in a read, already checked. */
export function overridesOf(raw: Readonly<Record<string, unknown>> | undefined): TypeOverrides {
  const checked: Record<string, CommonType> = {};
  for (const [name, type] of Object.entries(raw ?? {})) {
    if (!isCommonType(type)) {
      throw new SourceError("configuration", "A corrected column type is not a known type");
    }
    checked[name] = type;
  }
  return checked;
}

// ── Values ─────────────────────────────────────────────────────────────────────────────

function cannotRead(name: string, type: CommonType): SourceError {
  // The message is fixed. The source one names the column, never the value.
  return new SourceError("configuration", "A column cannot be read as its type", {
    sourceMessage: `column "${name}" cannot be read as ${type}`,
  });
}

function asText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw instanceof UnsafeInteger) return raw.digits;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return JSON.stringify(raw) ?? "null";
}

function convert(type: CommonType, raw: unknown): CommonValue {
  if (type === "text") return asText(raw);
  if (type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return toCommonValue("boolean", raw);
  }
  if (raw instanceof UnsafeInteger) {
    if (type === "integer" || type === "decimal") return toCommonValue(type, raw.digits);
    if (type === "float") return toCommonValue("float", Number(raw.digits));
    return toCommonValue(type, raw.toJSON());
  }
  return toCommonValue(type, raw);
}

/** A value of the response in the single form of the type of its column. */
export function coerce(name: string, type: CommonType, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  try {
    return convert(type, raw);
  } catch (error) {
    // `toCommonValue` rejects with an internal error what does not have the shape of its type.
    if (error instanceof AppError && error.details.reason === "invalid_common_value") {
      throw cannotRead(name, type);
    }
    throw error;
  }
}

/** A value that brings nothing: null, an empty object or an empty list. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isPlainObject(value) && Object.keys(value).length === 0;
}

/** A row with one value per column of the plan. */
export function encodeRecord(record: PlainObject, plan: ColumnPlan): Row {
  const values = flattenRecord(record, plan.depth, plan.whole);
  for (const [name, value] of values) {
    // It was an object flattened into columns and now it is something else: those columns have
    // nowhere to come from. It is an error, like a value that does not fit its type, and not
    // silently null columns.
    if (plan.nested.has(name) && !isEmptyValue(value)) {
      throw new SourceError("configuration", "A field of the records changed shape", {
        sourceMessage: `field "${name}" was an object in the first page`,
      });
    }
  }
  return plan.columns.map((column) => coerce(column.name, column.type, values.get(column.name)));
}
