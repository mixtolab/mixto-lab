/**
 * How Postgres types are carried to the ten common types of the contract, and the values from one
 * side to the other.
 *
 * Rows are requested from the source as text and converted here, per column. The Postgres library
 * decides nothing: that way a large integer, a decimal or a date arrive in the single form of the
 * type, without going through a machine number or a server time zone.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type QueryParam,
  toCommonValue,
} from "@mixto/connectors";

/** The common type of each Postgres type that is recognized, by its number (OID). */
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

/**
 * The common type of a Postgres type. What is not recognized (uuid, intervals, ranges, arrays,
 * custom types) arrives as text, just as the source writes it.
 */
export function commonTypeOfOid(oid: number): CommonType {
  return TYPE_BY_OID.get(oid) ?? "text";
}

/** A result field, with only what is needed of it. */
export interface ResultField {
  readonly name: string;
  readonly dataTypeID: number;
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.name, type: commonTypeOfOid(field.dataTypeID) }));
}

/** A `bytea` written in hexadecimal (`\x0102`) to bytes. */
function bytesOf(text: string): Uint8Array {
  if (!text.startsWith("\\x")) {
    // The `escape` output is not requested: if it arrived, it is an error of the connector, not of
    // the data.
    throw new TypeError("A binary value did not come in hexadecimal form");
  }
  return Uint8Array.from(Buffer.from(text.slice(2), "hex"));
}

/** A value as Postgres writes it in text to the single form of its common type. */
function convert(type: CommonType, text: string): CommonValue {
  switch (type) {
    case "text":
      return text;
    case "boolean":
      return text === "t" || text === "true";
    case "binary":
      return toCommonValue("binary", bytesOf(text));
    case "json":
      return toCommonValue("json", JSON.parse(text));
    default:
      return toCommonValue(type, text);
  }
}

/** Converts the rows that arrived as text, one by one, according to the type of each column. */
export function createRowConverter(
  columns: readonly ColumnInfo[],
): (raw: readonly (string | null)[]) => readonly CommonValue[] {
  return (raw) =>
    columns.map((column, index) => {
      const text = raw[index];
      return text === null || text === undefined ? null : convert(column.type, text);
    });
}

/**
 * The value of a parameter as text, which is how Postgres receives it and types it by its place.
 */
export function paramText(param: QueryParam): string | null {
  const { value } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/**
 * A type reader that converts nothing: it leaves each value as text. It is passed to each query so
 * that the library does not interpret dates or numbers on its own.
 */
export const RAW_TEXT_TYPES = {
  getTypeParser: () => (value: string) => value,
};
