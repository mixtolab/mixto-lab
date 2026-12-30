/**
 * The types and values of the store in Postgres, in both directions:
 * - On loading, each common type goes to a Postgres type, and each value travels as text inside an
 *   array (one parameter per column, never pasted into the query) and is converted in the database.
 * - On reading, each Postgres type that is recognized goes back to its common type, and the rest
 *   arrives as text, as the database writes it.
 *
 * Reading follows the same table as the Postgres connector (ADR 0026): results arrive as text and
 * are converted here, so a large integer, a decimal or a date arrive in the single form of their
 * type. The code is not shared because the store is part of the installation and does not depend on
 * a connector.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  isCommonValue,
  type QueryParam,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";

// ── On reading ────────────────────────────────────────────────────────────────────────────

/** The common type of each recognized Postgres type, by its number (OID). */
const TYPE_BY_OID: ReadonlyMap<number, CommonType> = new Map<number, CommonType>([
  [16, "boolean"], // bool
  [17, "binary"], // bytea
  [20, "integer"], // int8
  [21, "integer"], // int2
  [23, "integer"], // int4
  [26, "integer"], // oid
  [114, "json"], // json
  [700, "float"], // float4
  [701, "float"], // float8
  [1082, "date"], // date
  [1083, "time"], // time
  [1114, "datetime"], // timestamp
  [1184, "datetime"], // timestamptz
  [1700, "decimal"], // numeric
  [3802, "json"], // jsonb
]);

export function commonTypeOfOid(oid: number): CommonType {
  return TYPE_BY_OID.get(oid) ?? "text";
}

export interface ResultField {
  readonly name: string;
  readonly dataTypeID: number;
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.name, type: commonTypeOfOid(field.dataTypeID) }));
}

function convert(type: CommonType, text: string): CommonValue {
  switch (type) {
    case "text":
      return text;
    case "boolean":
      return text === "t" || text === "true";
    case "binary":
      // The session asks for binaries in hexadecimal (`\x0102`).
      if (!text.startsWith("\\x")) throw new TypeError("A binary value did not come in hex");
      return toCommonValue("binary", Uint8Array.from(Buffer.from(text.slice(2), "hex")));
    case "json":
      return toCommonValue("json", JSON.parse(text));
    default:
      return toCommonValue(type, text);
  }
}

/** Converts a row that arrived as text, according to the type of each column. */
export function createRowConverter(
  columns: readonly ColumnInfo[],
): (raw: readonly (string | null)[]) => readonly CommonValue[] {
  return (raw) =>
    columns.map((column, index) => {
      const text = raw[index];
      return text === null || text === undefined ? null : convert(column.type, text);
    });
}

/** The value of a parameter as text: Postgres gives it the type from the place where it appears. */
export function paramText(param: QueryParam): string | null {
  const { value } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** A type reader that leaves each value as text: the library interprets nothing. */
export const RAW_TEXT_TYPES = {
  getTypeParser: () => (value: string) => value,
};

// ── On loading ──────────────────────────────────────────────────────────────────────────

/** How the store keeps a common type: the column type and how the text is converted. */
export interface StorageType {
  readonly sourceType: string;
  /** The expression that takes the text of column `ref` to its type. */
  readonly cast: (ref: string) => string;
}

const plain = (sourceType: string): StorageType => ({
  sourceType,
  cast: (ref) => `${ref}::${sourceType}`,
});

/**
 * The Postgres types of each common type. Dates and times go apart: they have two forms. Dates,
 * times and dates with time are kept down to the microsecond; anything finer is rounded.
 */
export const STORAGE: Readonly<Record<Exclude<CommonType, "datetime">, StorageType>> = {
  text: plain("text"),
  // An integer that does not fit in 64 bits makes the load fail: it is declared as decimal.
  integer: plain("bigint"),
  decimal: plain("numeric"),
  float: plain("double precision"),
  boolean: plain("boolean"),
  date: plain("date"),
  time: plain("time without time zone"),
  json: plain("jsonb"),
  binary: { sourceType: "bytea", cast: (ref) => `decode(${ref}, 'base64')` },
};

/** A date and time that is an instant (it ends in `Z`, ADR 0022). */
export const INSTANT = plain("timestamp with time zone");
/** A date and time without zone: the time of a place that is not said. */
export const LOCAL_DATETIME = plain("timestamp without time zone");

/** Whether a stored column of dates and times keeps instants; if not, clock times without a zone. */
export const keepsInstants = ({ sourceType }: { readonly sourceType: string }): boolean =>
  sourceType === INSTANT.sourceType;

/**
 * A column of dates and times keeps one of the two forms, that of its first value, to return each
 * value the same as it arrived.
 */
export const isInstant = (value: string): boolean => value.endsWith("Z");

/**
 * A value that does not fit in its column. The class is a configuration one: it is fixed by
 * choosing another type for the column. It names the column by its position, never by its name or
 * value.
 */
export function doesNotFit(column: number, why: string): SourceError {
  return new SourceError("configuration", "A value does not fit the type of its column", {
    sourceMessage: `Column ${column + 1}: ${why}`,
  });
}

/** Why the database did not accept a value, by its code (those of class 22). */
const REJECTIONS: Readonly<Record<string, string>> = {
  "22003": "a number is out of range",
  "22008": "a date or time is out of range",
  "22007": "a date or time does not have a valid form",
  "22P02": "a value does not have the form of its type",
  "22021": "a text has a character the store cannot keep",
  "22P05": "a text has a character the store cannot keep",
};

/**
 * A value that the database did not accept for its type (an integer out of range, a year zero). The
 * database message repeats the value in quotes, and this detail is kept in the table's ledger and
 * travels to whoever loaded: that is why it carries the class of the failure, by its code, and not
 * that message.
 */
export function rejectedValue(state: string): SourceError {
  const why = REJECTIONS[state] ?? "it does not fit the type of its column";
  return new SourceError("configuration", "A value does not fit the type of its column", {
    sourceMessage: `the store rejected a value: ${why} (${state})`,
  });
}

/**
 * The last instants of the year 9999 that the store rounds up: it keeps down to the microsecond,
 * and from `23:59:59.9999995` the rounding crosses into the year 10000. Postgres accepts it, but
 * the common type does not reach there and the read would return it null, without warning. It is
 * rejected on loading, with a visible error (ADR 0089).
 */
const ROUNDS_PAST_LAST_YEAR = /^9999-12-31T23:59:59\.999999[5-9]/;

/**
 * The text a value travels with, already checked against its type. What does not have the common
 * form of its type is a failure of whoever delivers the rows (a connector), not of the data: it
 * comes out as an internal error, without the value. The form of dates and times is checked by
 * whoever loads.
 */
export function storageText(
  type: CommonType,
  column: number,
  value: CommonValue | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (!isCommonValue(type, value)) {
    throw new AppError("internal", "A row to load does not have the common form of its type", {
      details: { reason: "invalid_rows", column },
    });
  }
  switch (type) {
    case "text": {
      const text = String(value);
      // A Postgres text cannot carry the null character.
      if (text.includes("\u0000")) throw doesNotFit(column, "text with a NUL character");
      return text;
    }
    case "json": {
      const text = JSON.stringify(value);
      if (text.includes("\\u0000")) throw doesNotFit(column, "JSON with a NUL character");
      return text;
    }
    case "boolean":
      return value === true ? "true" : "false";
    case "datetime": {
      const text = String(value);
      if (ROUNDS_PAST_LAST_YEAR.test(text)) {
        throw doesNotFit(column, "a date and time that rounds up to the year 10000");
      }
      return text;
    }
    default:
      return String(value);
  }
}
