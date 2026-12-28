/**
 * Cómo se llevan los tipos de SQL Server a los diez tipos comunes del contrato, y los valores de un
 * lado al otro.
 *
 * El controlador entrega como texto los enteros grandes y, con el parche del repositorio, los
 * `decimal`, `numeric`, `money` y `smallmoney`: así no pasan por un número de la máquina, que
 * guarda unas 15 cifras.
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

/** Lo que se usa de la columna que describe el controlador. */
export interface ResultField {
  readonly colName: string;
  readonly type: { readonly name: string };
  readonly dataLength?: number | undefined;
}

const INTEGERS = ["TinyInt", "SmallInt", "Int", "IntN", "BigInt"];
const DECIMALS = ["Decimal", "DecimalN", "Numeric", "NumericN", "Money", "MoneyN", "SmallMoney"];
const FLOATS = ["Real", "Float", "FloatN"];
const DATETIMES = ["DateTime", "DateTimeN", "SmallDateTime", "DateTime2", "DateTimeOffset"];
/** `UDT` son los tipos propios del servidor (`geography`, `hierarchyid`), que llegan en bytes. */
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

/** Todo lo demás es texto, también `xml`, `uniqueidentifier` y `sql_variant`. */
export function commonTypeOf(field: ResultField): CommonType {
  return TYPE_OF.get(field.type.name) ?? "text";
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.colName, type: commonTypeOf(field) }));
}

/**
 * Una fecha y hora del controlador como texto, con las diezmillonésimas de segundo que guarda el
 * servidor. El controlador entrega un `Date` (milésimas) y aparte lo que sobra, en segundos
 * (`nanosecondsDelta`).
 */
export function clockText(value: Date): string {
  const delta: unknown = Reflect.get(value, "nanosecondsDelta");
  const ticks = typeof delta === "number" ? Math.round(delta * 1e7) : 0;
  const iso = value.toISOString();
  return ticks === 0 ? iso.slice(0, -1) : `${iso.slice(0, -1)}${String(ticks).padStart(4, "0")}`;
}

/** Un `sql_variant` trae un valor de cualquier tipo: se escribe como texto. */
function variantText(raw: unknown): string {
  if (raw instanceof Date) return clockText(raw);
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString("hex");
  return String(raw);
}

/**
 * Un número exacto llega como texto. Uno que llegue como número de la máquina ya perdió cifras: el
 * parche del controlador no está puesto, y eso es una falla de la instalación.
 */
function exactText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  throw new AppError("internal", "The driver gave an exact number as a floating point number");
}

/** Un valor tal como lo entrega el controlador a la forma única de su tipo común. */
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
    // `datetimeoffset` llega ya en UTC: es un instante. Los demás son horas de reloj.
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

/** El servidor redondea callado lo que no cabe en el tipo de la marca: se rechaza antes. */
function numberText(value: string, fraction: number): string {
  const match = /^-?(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw outOfRange();
  const whole = (match[1] ?? "").replace(/^0+(?=\d)/, "").length;
  if ((match[2]?.length ?? 0) > fraction || whole > MAX_DIGITS - fraction) throw outOfRange();
  return value;
}

/** El valor de un parámetro como texto, que es como se manda; la marca le da su tipo. */
export function paramText(param: QueryParam): string | null {
  const { value, type } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = String(value);
  if (type === "integer") return numberText(text, 0);
  if (type === "decimal") return numberText(text, MAX_FRACTION);
  // Un instante se manda como su hora de UTC, sin la `Z`.
  if (type === "datetime") return text.replace(/Z$/, "");
  return text;
}
