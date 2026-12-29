/**
 * How MySQL and MariaDB types are carried to the ten common types of the contract, and the values
 * from one side to the other.
 *
 * The library delivers large integers, decimals, dates and times as text (see `connection.ts`):
 * that way they do not go through a machine number or a client time zone.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type QueryParam,
  SourceError,
  shortestFloat32,
  toCommonValue,
} from "@mixto/connectors";

/** The type numbers of the MySQL protocol that are told apart. */
export const MYSQL_TYPE = {
  decimal: 0,
  tiny: 1,
  short: 2,
  long: 3,
  float: 4,
  double: 5,
  null: 6,
  timestamp: 7,
  longlong: 8,
  int24: 9,
  date: 10,
  time: 11,
  datetime: 12,
  year: 13,
  newdate: 14,
  bit: 16,
  vector: 242,
  json: 245,
  newdecimal: 246,
  geometry: 255,
} as const;

/** The character set that marks bytes without text (`binary`). */
const BINARY_CHARSET = 63;

/** A result field, with only what is needed of it. */
export interface ResultField {
  readonly name: string;
  readonly columnType: number;
  readonly characterSet: number;
  readonly columnLength: number;
  /** MariaDB stores JSON as long text and only says it here (`json`). */
  readonly extendedFormat?: string;
}

/**
 * The common type of a result column.
 *
 * - `TINYINT(1)` is an integer, not a boolean: it admits from -128 to 127, and calling it boolean
 *   would lose the value. Boolean is `BIT(1)`.
 * - `TIME` is text: in MySQL it is a duration of up to ±838 hours, which does not fit in `time`.
 */
export function commonTypeOf(field: ResultField): CommonType {
  if (field.extendedFormat === "json") return "json";
  switch (field.columnType) {
    case MYSQL_TYPE.tiny:
    case MYSQL_TYPE.short:
    case MYSQL_TYPE.long:
    case MYSQL_TYPE.int24:
    case MYSQL_TYPE.longlong:
    case MYSQL_TYPE.year:
      return "integer";
    case MYSQL_TYPE.decimal:
    case MYSQL_TYPE.newdecimal:
      return "decimal";
    case MYSQL_TYPE.float:
    case MYSQL_TYPE.double:
      return "float";
    case MYSQL_TYPE.date:
    case MYSQL_TYPE.newdate:
      return "date";
    case MYSQL_TYPE.datetime:
    case MYSQL_TYPE.timestamp:
      return "datetime";
    case MYSQL_TYPE.time:
    case MYSQL_TYPE.null:
      return "text";
    case MYSQL_TYPE.bit:
      return field.columnLength === 1 ? "boolean" : "binary";
    case MYSQL_TYPE.json:
      return "json";
    case MYSQL_TYPE.geometry:
    case MYSQL_TYPE.vector:
      return "binary";
    default:
      return field.characterSet === BINARY_CHARSET ? "binary" : "text";
  }
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.name, type: commonTypeOf(field) }));
}

/** A value as the library delivers it to the single form of its common type. */
function convert(type: CommonType, field: ResultField, raw: unknown): CommonValue {
  if (type === "boolean" && raw instanceof Uint8Array) return raw.some((byte) => byte !== 0);
  if (type === "float" && field.columnType === MYSQL_TYPE.float && typeof raw === "number") {
    return toCommonValue("float", shortestFloat32(raw));
  }
  if (type === "datetime" && field.columnType === MYSQL_TYPE.timestamp && typeof raw === "string") {
    // The session asks for instants in UTC (`time_zone = '+00:00'`).
    return toCommonValue("datetime", `${raw}Z`);
  }
  if (type === "json" && typeof raw === "string") return toCommonValue("json", JSON.parse(raw));
  return toCommonValue(type, raw);
}

/** Converts the rows as they arrive, one by one, according to the type of each column. */
export function createRowConverter(
  fields: readonly ResultField[],
): (raw: readonly unknown[]) => readonly CommonValue[] {
  const types = fields.map(commonTypeOf);
  return (raw) =>
    fields.map((field, index) => {
      const value = raw[index];
      const type = types[index] ?? "text";
      return value === null || value === undefined ? null : convert(type, field, value);
    });
}

/** How many digits the types that numbers are marked with hold (see the manifest). */
const MAX_DIGITS = 65;
const MAX_FRACTION = 30;

function outOfRange(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `A number parameter has more digits than the source keeps: at most ${MAX_DIGITS}, ${MAX_FRACTION} of them after the point`,
  });
}

/**
 * The server silently trims a number that does not fit in the placeholder type: it is rejected
 * beforehand.
 */
function numberText(value: string, fraction: number): string {
  const match = /^-?(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw outOfRange();
  const whole = (match[1] ?? "").replace(/^0+(?=\d)/, "").length;
  if ((match[2]?.length ?? 0) > fraction || whole > MAX_DIGITS - fraction) throw outOfRange();
  return value;
}

/** The value of a parameter as text, which is how it is sent; the placeholder gives it its type. */
export function paramText(param: QueryParam): string | null {
  const { value, type } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = String(value);
  if (type === "integer") return numberText(text, 0);
  if (type === "decimal") return numberText(text, MAX_FRACTION);
  // The session is in UTC: an instant is sent as its UTC time, without the `Z`.
  if (type === "datetime") return text.replace("T", " ").replace(/Z$/, "");
  return text;
}
