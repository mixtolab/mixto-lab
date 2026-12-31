/**
 * From MongoDB documents to rows with typed columns.
 *
 * - `ColumnPlanner` looks at documents one at a time and notes which fields they bring and of what
 *   type. It keeps none: a whole collection can be looked at without holding it in memory.
 * - `ColumnPlan` is the columns that came out: it flattens nested documents (`customer.name`) and
 *   gives each column the type that covers everything seen, or the one the person corrected.
 * - `encodeDocument` builds a row. A value that does not fit the type of its column is an error, not a
 *   silent null; a field that is not in the plan, whatever the person's option says.
 *
 * MongoDB does say the type of each value, so a text shaped like a date stays as text: it is not
 * guessed.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  isCommonType,
  type JsonValue,
  type Row,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { BSON } from "mongodb";
import type { NewFields } from "./manifest";

export type PlainDocument = Record<string, unknown>;

/** Cap of columns of a collection. More than that are almost always keys that are actually data. */
export const MAX_COLUMNS = 500;
const MAX_JSON_DEPTH = 200;

/** Reads a document without losing the type of its numbers. */
export function decodeDocument(bytes: Uint8Array): PlainDocument {
  try {
    return BSON.deserialize(bytes, {
      promoteValues: false,
      promoteBuffers: false,
      promoteLongs: false,
      // Without this it arrives as the language's one, which from outside is an empty document.
      bsonRegExp: true,
    });
  } catch (error) {
    throw new SourceError("configuration", "A document of the collection cannot be read", {
      sourceMessage: error instanceof Error ? error.message : "invalid document",
    });
  }
}

/** A nested document, and not a value of MongoDB's own or a list. */
export function isPlainDocument(value: unknown): value is PlainDocument {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Uint8Array) &&
    !(value instanceof BSON.BSONValue)
  );
}

/** A value that brings nothing: null, an empty document or an empty list. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isPlainDocument(value) && Object.keys(value).length === 0;
}

// ── Flatten ────────────────────────────────────────────────────────────────────────────

/**
 * The values of a document, one per column, with the name of each key joined by dots. What is in
 * `whole` is not flattened (a column that is read whole), nor an empty document nor a list. If
 * `nested` is passed, the names of the flattened documents are noted there.
 */
export function flattenDocument(
  document: PlainDocument,
  depth: number,
  whole: ReadonlySet<string>,
  nested?: Set<string>,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (prefix: string | null, current: PlainDocument, level: number): void => {
    for (const [key, value] of Object.entries(current)) {
      const name = prefix === null ? key : `${prefix}.${key}`;
      if (level < depth && isPlainDocument(value) && !isEmptyValue(value) && !whole.has(name)) {
        nested?.add(name);
        walk(name, value, level + 1);
        continue;
      }
      if (out.has(name)) {
        throw new SourceError(
          "configuration",
          "Two fields of a document end up as the same column",
          { sourceMessage: `two fields end up as the column "${name}"` },
        );
      }
      out.set(name, value);
    }
  };
  walk(null, document, 0);
  return out;
}

// ── Types ──────────────────────────────────────────────────────────────────────────────

/** What is seen in a column. `wide` is an integer that does not fit exactly in a machine number. */
type Seen =
  | "text"
  | "integer"
  | "wide"
  | "float"
  | "decimal"
  | "boolean"
  | "datetime"
  | "binary"
  | "json"
  | "empty";

const UUID_SUBTYPE = 4;

/** What a value is, and what its type is called in the source. */
function kindOf(value: unknown): readonly [Seen, string] | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return ["text", "string"];
  if (typeof value === "boolean") return ["boolean", "bool"];
  if (value instanceof Date) return ["datetime", "date"];
  if (Array.isArray(value)) return [value.length === 0 ? "empty" : "json", "array"];
  if (value instanceof BSON.Int32) return ["integer", "int"];
  if (value instanceof BSON.Double) return ["float", "double"];
  if (value instanceof BSON.Decimal128) return ["decimal", "decimal"];
  if (value instanceof BSON.ObjectId) return ["text", "objectId"];
  if (value instanceof BSON.BSONSymbol) return ["text", "symbol"];
  // `Timestamp` is a child class of `Long`, but it is not a number: it is an internal mark.
  if (value instanceof BSON.Timestamp) return ["json", "timestamp"];
  if (value instanceof BSON.Long) {
    return [Number.isSafeInteger(value.toNumber()) ? "integer" : "wide", "long"];
  }
  if (value instanceof BSON.Binary) {
    return value.sub_type === UUID_SUBTYPE && value.length() === 16
      ? ["text", "uuid"]
      : ["binary", "binData"];
  }
  if (isPlainDocument(value)) return [isEmptyValue(value) ? "empty" : "json", "object"];
  return ["json", "other"];
}

/**
 * The type that covers everything seen in a column: the same one if all agree, a number if all are
 * numbers, JSON if there are documents or lists, and text in any other case. A long integer next to a
 * floating point number becomes decimal: as a float it would lose digits without warning.
 */
function unify(seen: ReadonlySet<Seen>): CommonType {
  if (seen.size === 0) return "text";
  if (seen.has("json") || seen.has("empty")) return "json";
  const kinds = new Set<Exclude<Seen, "wide" | "json" | "empty">>();
  for (const kind of seen) {
    if (kind === "wide") kinds.add("integer");
    else if (kind !== "json" && kind !== "empty") kinds.add(kind);
  }
  const [only] = kinds;
  if (kinds.size === 1 && only !== undefined) return only;
  const numbers = [...kinds].every(
    (kind) => kind === "integer" || kind === "float" || kind === "decimal",
  );
  if (!numbers) return "text";
  return kinds.has("decimal") || seen.has("wide") ? "decimal" : "float";
}

export type TypeOverrides = Readonly<Record<string, CommonType>>;

/** The corrected types that arrive in a read, already checked. */
export function overridesOf(raw: Readonly<Record<string, unknown>> | undefined): TypeOverrides {
  const checked: [string, CommonType][] = [];
  for (const [name, type] of Object.entries(raw ?? {})) {
    if (!isCommonType(type)) {
      throw new SourceError("configuration", "A corrected column type is not a known type");
    }
    checked.push([name, type]);
  }
  return Object.fromEntries(checked);
}

/** The columns of a read. */
export interface ColumnPlan {
  readonly columns: readonly ColumnInfo[];
  readonly depth: number;
  /** The columns that are read whole, without flattening what they bring. */
  readonly whole: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
}

interface Field {
  readonly kinds: Set<Seen>;
  readonly sourceTypes: Set<string>;
}

function tooManyColumns(): SourceError {
  return new SourceError("limit_exceeded", "The documents have too many columns", {
    sourceMessage: `more than ${MAX_COLUMNS} columns: flatten fewer levels so that nested documents stay as JSON`,
  });
}

/** The names that have columns inside: with `customer.name` in the list, `customer`. */
function parentsOf(names: Iterable<string>): Set<string> {
  const parents = new Set<string>();
  for (const name of names) {
    for (let dot = name.indexOf("."); dot > 0; dot = name.indexOf(".", dot + 1)) {
      parents.add(name.slice(0, dot));
    }
  }
  return parents;
}

/**
 * Gathers what the documents bring and decides the columns. They go in the order in which they
 * appear.
 */
export class ColumnPlanner {
  private readonly fields = new Map<string, Field>();
  private readonly nested = new Set<string>();
  /**
   * The corrected ones that are read whole. If an inner column was also corrected, no: the field is
   * sometimes a document and sometimes something else, and its documents are still flattened.
   */
  private readonly whole: ReadonlySet<string>;

  constructor(
    private readonly depth: number,
    private readonly overrides: TypeOverrides,
  ) {
    const names = Object.keys(overrides);
    const parents = parentsOf(names);
    this.whole = new Set(names.filter((name) => !parents.has(name)));
  }

  add(document: PlainDocument): void {
    for (const [name, value] of flattenDocument(document, this.depth, this.whole, this.nested)) {
      let field = this.fields.get(name);
      if (!field) {
        if (this.fields.size >= MAX_COLUMNS) throw tooManyColumns();
        field = { kinds: new Set(), sourceTypes: new Set() };
        this.fields.set(name, field);
      }
      const kind = kindOf(value);
      if (kind === null) continue;
      field.kinds.add(kind[0]);
      field.sourceTypes.add(kind[1]);
    }
  }

  finish(): ColumnPlan {
    const columns: ColumnInfo[] = [];
    // Every document has `_id`: an empty collection is a table without rows, not an error.
    if (this.fields.size === 0 && !Object.hasOwn(this.overrides, "_id")) {
      columns.push({ name: "_id", type: "text" });
    }
    for (const [name, { kinds, sourceTypes }] of this.fields) {
      const override = Object.hasOwn(this.overrides, name) ? this.overrides[name] : undefined;
      // A document that sometimes comes null or empty already has its columns: that does not add
      // another.
      const onlyEmpty = [...kinds].every((kind) => kind === "empty");
      if (override === undefined && this.nested.has(name) && onlyEmpty) continue;
      const sourceType = [...sourceTypes].sort().join(" | ").slice(0, 100);
      columns.push({
        name,
        type: override ?? unify(kinds),
        ...(sourceType === "" ? {} : { sourceType }),
      });
    }
    // A corrected column that did not appear is delivered anyway, empty: a table already being
    // queried does not lose a column because no document brings it today.
    for (const [name, type] of Object.entries(this.overrides)) {
      if (!this.fields.has(name)) columns.push({ name, type });
    }
    if (columns.length > MAX_COLUMNS) throw tooManyColumns();
    const names = new Set(columns.map((column) => column.name));
    // A field that was sometimes a document and sometimes something else is a column, and is still
    // flattened.
    const parents = parentsOf(names);
    const whole = new Set(
      [...names].filter(
        (name) => this.whole.has(name) || !(this.nested.has(name) || parents.has(name)),
      ),
    );
    return { columns, depth: this.depth, whole, names };
  }
}

// ── Values ─────────────────────────────────────────────────────────────────────────────

/**
 * A value as ordinary JSON. What JSON does not have goes as text: an identifier, a date in UTC, a
 * decimal and a long integer with all their digits. What is MongoDB's own and has no other form (an
 * internal mark, a regular expression) goes as its own JSON writes it.
 */
export function jsonOf(value: unknown, depth = 0): JsonValue {
  if (value === null || value === undefined || depth > MAX_JSON_DEPTH) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (value instanceof Date) return toCommonValue("datetime", value) as string | null;
  if (Array.isArray(value)) return value.map((item) => jsonOf(item, depth + 1));
  if (value instanceof BSON.Int32) return value.valueOf();
  if (value instanceof BSON.Double) {
    const number = value.valueOf();
    return Number.isFinite(number) ? number : null;
  }
  if (value instanceof BSON.Long && !(value instanceof BSON.Timestamp)) {
    const number = value.toNumber();
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  if (
    value instanceof BSON.Decimal128 ||
    value instanceof BSON.ObjectId ||
    value instanceof BSON.BSONSymbol ||
    value instanceof BSON.Binary
  ) {
    return asText(value);
  }
  if (isPlainDocument(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, jsonOf(inner, depth + 1)]),
    );
  }
  return BSON.EJSON.serialize({ value }, { relaxed: true }).value;
}

function asText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (typeof raw === "boolean") return String(raw);
  if (raw instanceof BSON.ObjectId) return raw.toHexString();
  if (raw instanceof BSON.Binary) {
    return raw.sub_type === UUID_SUBTYPE && raw.length() === 16
      ? raw.toUUID().toHexString(true)
      : raw.toString("base64");
  }
  if (raw instanceof BSON.BSONSymbol) return raw.valueOf();
  if (raw instanceof BSON.Int32 || raw instanceof BSON.Double) return String(raw.valueOf());
  if (raw instanceof BSON.Decimal128) return raw.toString();
  if (raw instanceof BSON.Long && !(raw instanceof BSON.Timestamp)) return raw.toString();
  if (raw instanceof Date) return toCommonValue("datetime", raw) ?? "";
  return JSON.stringify(jsonOf(raw));
}

function isNumber(raw: unknown): boolean {
  return (
    raw instanceof BSON.Int32 ||
    raw instanceof BSON.Double ||
    raw instanceof BSON.Decimal128 ||
    (raw instanceof BSON.Long && !(raw instanceof BSON.Timestamp))
  );
}

// With the point and the digits after it in a group of their own (ADR 0231 and 0334).
const NUMBER_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

/** A number written in a single way: its digits without spare zeros, and its exponent. */
function digitsOf(text: string): string | null {
  const match = NUMBER_TEXT.exec(text);
  if (!match) return null;
  const [, sign, whole = "", fraction = "", exponent = "0"] = match;
  const digits = (whole + fraction).replace(/^0+/, "");
  // Counted from the end: `0+$` starts again at each zero of a run that does not reach the end, so
  // its time grows with the square of the length.
  let end = digits.length;
  while (digits[end - 1] === "0") end -= 1;
  const short = digits.slice(0, end);
  if (short === "") return "0";
  const power = Number(exponent) - fraction.length + (digits.length - short.length);
  return `${sign === "-" ? "-" : ""}${short}e${power}`;
}

/**
 * Whether the value comes back with the same digits after going through a floating point number.
 */
function fitsFloat(raw: unknown): boolean {
  const isLong = raw instanceof BSON.Long && !(raw instanceof BSON.Timestamp);
  if (!(typeof raw === "string" || isLong || raw instanceof BSON.Decimal128)) return true;
  const text = asText(raw);
  const digits = digitsOf(text);
  // What is not a number (or is an infinity) is resolved by the common form of its type.
  return digits === null || digits === digitsOf(String(Number(text)));
}

function cannotRead(name: string, type: CommonType, why = ""): SourceError {
  // It names the column, never the value.
  return new SourceError("configuration", "A column cannot be read as its type", {
    sourceMessage: `column "${name}" cannot be read as ${type}${why}`,
  });
}

function convert(type: CommonType, raw: unknown): CommonValue {
  switch (type) {
    case "json":
      return toCommonValue("json", jsonOf(raw));
    case "text":
      return raw instanceof Date ? toCommonValue("datetime", raw) : asText(raw);
    case "integer":
    case "decimal":
      return toCommonValue(type, isNumber(raw) ? asText(raw) : raw);
    case "float":
      return toCommonValue("float", isNumber(raw) ? Number(asText(raw)) : raw);
    case "boolean":
      if (raw === "true") return true;
      if (raw === "false") return false;
      return toCommonValue("boolean", raw);
    case "date":
      // The day in UTC, which is how MongoDB stores a date without a time.
      return raw instanceof Date
        ? (toCommonValue("datetime", raw)?.slice(0, 10) ?? null)
        : toCommonValue("date", raw);
    case "binary":
      return toCommonValue(
        "binary",
        raw instanceof BSON.Binary ? raw.buffer.subarray(0, raw.length()) : raw,
      );
    default:
      return toCommonValue(type, raw);
  }
}

/** A value in the single form of the type of its column. */
export function coerce(name: string, type: CommonType, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  if (type === "float" && !fitsFloat(raw)) {
    throw cannotRead(name, type, ": a value has more digits than it keeps; choose decimal");
  }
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

/** A row with one value per column of the plan. */
export function encodeDocument(
  document: PlainDocument,
  plan: ColumnPlan,
  newFields: NewFields,
): Row {
  const values = flattenDocument(document, plan.depth, plan.whole);
  if (newFields === "stop") {
    for (const [name, value] of values) {
      if (!plan.names.has(name) && !isEmptyValue(value)) {
        throw new SourceError(
          "configuration",
          "A document has a field that was not in the ones looked at",
          {
            sourceMessage: `field "${name}" is not in the documents looked at to choose the columns`,
          },
        );
      }
    }
  }
  return plan.columns.map((column) => coerce(column.name, column.type, values.get(column.name)));
}
