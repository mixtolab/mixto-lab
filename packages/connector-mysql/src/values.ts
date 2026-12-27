/**
 * Cómo se llevan los tipos de MySQL y MariaDB a los diez tipos comunes del contrato, y los valores
 * de un lado al otro.
 *
 * La librería entrega enteros grandes, decimales, fechas y horas como texto (ver
 * `connection.ts`): así no pasan por un número de máquina ni por una zona horaria del cliente.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type QueryParam,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";

/** Los números de tipo del protocolo de MySQL que se distinguen. */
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

/** El juego de caracteres que marca bytes sin texto (`binary`). */
const BINARY_CHARSET = 63;

/** Un campo de resultado, con lo único que se necesita de él. */
export interface ResultField {
  readonly name: string;
  readonly columnType: number;
  readonly characterSet: number;
  readonly columnLength: number;
  /** MariaDB guarda JSON como texto largo y solo lo dice aquí (`json`). */
  readonly extendedFormat?: string;
}

/**
 * El tipo común de una columna de resultado.
 *
 * - `TINYINT(1)` es un entero, no un booleano: admite de -128 a 127, y llamarlo booleano perdería
 *   el valor. Booleano es `BIT(1)`.
 * - `TIME` es texto: en MySQL es una duración de hasta ±838 horas, que no cabe en `time`.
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

/**
 * Un `FLOAT` (4 bytes) llega ensanchado a 8: 1.1 sería 1.100000023841858. Se entrega el número de
 * menos cifras que vuelve a ser el mismo `FLOAT`.
 */
export function shortestFloat32(value: number): number {
  for (let digits = 1; digits <= 9; digits += 1) {
    const candidate = Number(value.toPrecision(digits));
    if (Math.fround(candidate) === value) return candidate;
  }
  return value;
}

/** Un valor tal como lo entrega la librería a la forma única de su tipo común. */
function convert(type: CommonType, field: ResultField, raw: unknown): CommonValue {
  if (type === "boolean" && raw instanceof Uint8Array) return raw.some((byte) => byte !== 0);
  if (type === "float" && field.columnType === MYSQL_TYPE.float && typeof raw === "number") {
    return toCommonValue("float", shortestFloat32(raw));
  }
  if (type === "datetime" && field.columnType === MYSQL_TYPE.timestamp && typeof raw === "string") {
    // La sesión pide los instantes en UTC (`time_zone = '+00:00'`).
    return toCommonValue("datetime", `${raw}Z`);
  }
  if (type === "json" && typeof raw === "string") return toCommonValue("json", JSON.parse(raw));
  return toCommonValue(type, raw);
}

/** Convierte las filas tal como llegan, una por una, según el tipo de cada columna. */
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

/** Cuántas cifras guardan los tipos con que se marcan los números (ver el manifiesto). */
const MAX_DIGITS = 65;
const MAX_FRACTION = 30;

function outOfRange(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `A number parameter has more digits than the source keeps: at most ${MAX_DIGITS}, ${MAX_FRACTION} of them after the point`,
  });
}

/** El servidor recorta callado un número que no cabe en el tipo de la marca: se rechaza antes. */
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
  // La sesión está en UTC: un instante se manda como su hora de UTC, sin la `Z`.
  if (type === "datetime") return text.replace("T", " ").replace(/Z$/, "");
  return text;
}
