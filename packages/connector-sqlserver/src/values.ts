/**
 * How SQL Server types are carried to the ten common types of the contract, and the values from one
 * side to the other.
 *
 * The driver delivers large integers as text and, with the repository patch, `decimal`, `numeric`,
 * `money` and `smallmoney`: that way they do not go through a machine number, which holds about 15
 * digits.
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
import { AppError } from "@mixto/core";
import { MAX_DIGITS, MAX_FRACTION } from "./manifest";

/** What is used of the column the driver describes. */
export interface ResultField {
  readonly colName: string;
  readonly type: { readonly name: string };
  readonly dataLength?: number | undefined;
}

const INTEGERS = ["TinyInt", "SmallInt", "Int", "IntN", "BigInt"];
const DECIMALS = ["Decimal", "DecimalN", "Numeric", "NumericN", "Money", "MoneyN", "SmallMoney"];
const FLOATS = ["Real", "Float", "FloatN"];
const DATETIMES = ["DateTime", "DateTimeN", "SmallDateTime", "DateTime2", "DateTimeOffset"];
/** `UDT` are the server's own types (`geography`, `hierarchyid`), which arrive in bytes. */
const BINARIES = ["Binary", "VarBinary", "Image", "UDT"];

const TYPE_OF: ReadonlyMap<string, CommonType> = new Map<string, CommonType>([
  ...INTEGERS.map((name): [string, CommonType] => [name, "integer"]),
  ...DECIMALS.map((name): [string, CommonType] => [name, "decimal"]),
  ...FLOATS.map((name): [string, CommonType] => [name, "float"]),
  ...DATETIMES.map((name): [string, CommonType] => [name, "datetime"]),
  ...BINARIES.map((name): [string, CommonType] => [name, "binary"]),
  ["Bit", "boolean"],
  ["BitN", "boolean"],
  ["Date", "date"],
  ["Time", "time"],
  ["Json", "json"],
]);

/** Everything else is text, also `xml`, `uniqueidentifier` and `sql_variant`. */
export function commonTypeOf(field: ResultField): CommonType {
  return TYPE_OF.get(field.type.name) ?? "text";
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.colName, type: commonTypeOf(field) }));
}

/**
 * A date and time of the driver as text, with the ten-millionths of a second the server holds. The
 * driver delivers a `Date` (thousandths) and apart what is left over, in seconds
 * (`nanosecondsDelta`).
 */
export function clockText(value: Date): string {
  const delta: unknown = Reflect.get(value, "nanosecondsDelta");
  const ticks = typeof delta === "number" ? Math.round(delta * 1e7) : 0;
  const iso = value.toISOString();
  return ticks === 0 ? iso.slice(0, -1) : `${iso.slice(0, -1)}${String(ticks).padStart(4, "0")}`;
}

/** A `sql_variant` brings a value of any type: it is written as text. */
function variantText(raw: unknown): string {
  if (raw instanceof Date) return clockText(raw);
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString("hex");
  return String(raw);
}

/**
 * An exact number arrives as text. One that arrives as a machine number already lost digits: the
 * driver patch is not applied, and that is a failure of the installation.
 */
function exactText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  throw new AppError("internal", "The driver gave an exact number as a floating point number");
}

/** A value as the driver delivers it to the single form of its common type. */
export function convertValue(field: ResultField, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  const type = commonTypeOf(field);
  const name = field.type.name;
  if (type === "decimal") return toCommonValue("decimal", exactText(raw));
  if (type === "float" && typeof raw === "number") {
    const single = name === "Real" || (name === "FloatN" && field.dataLength === 4);
    return toCommonValue("float", single ? shortestFloat32(raw) : raw);
  }
  if (raw instanceof Date) {
    if (type === "date") return toCommonValue("date", raw.toISOString().slice(0, 10));
    if (type === "time") return toCommonValue("time", clockText(raw).slice(11));
    // `datetimeoffset` arrives already in UTC: it is an instant. The others are clock times.
    if (type === "datetime") {
      const zone = name === "DateTimeOffset" ? "Z" : "";
      return toCommonValue("datetime", `${clockText(raw)}${zone}`);
    }
  }
  if (name === "Variant") return toCommonValue("text", variantText(raw));
  if (type === "json" && typeof raw === "string") return toCommonValue("json", JSON.parse(raw));
  return toCommonValue(type, raw);
}

function outOfRange(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `A number parameter has more digits than the source keeps: at most ${MAX_DIGITS}, ${MAX_FRACTION} of them after the point`,
  });
}

/**
 * The server silently rounds what does not fit in the placeholder type: it is rejected beforehand.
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
  // An instant is sent as its UTC time, without the `Z`.
  if (type === "datetime") return text.replace(/Z$/, "");
  return text;
}
