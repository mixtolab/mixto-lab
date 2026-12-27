/**
 * Cómo se llevan los tipos de Postgres a los diez tipos comunes del contrato, y los valores de
 * un lado al otro.
 *
 * Las filas se piden a la fuente como texto y se convierten aquí, por columna. La librería de
 * Postgres no decide nada: así un entero grande, un decimal o una fecha llegan en la forma única
 * del tipo, sin pasar por un número de máquina ni por una zona horaria del servidor.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type QueryParam,
  toCommonValue,
} from "@mixto/connectors";

/** El tipo común de cada tipo de Postgres que se reconoce, por su número (OID). */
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
 * El tipo común de un tipo de Postgres. Lo que no se reconoce (uuid, intervalos, rangos,
 * arreglos, tipos propios) llega como texto, tal como lo escribe la fuente.
 */
export function commonTypeOfOid(oid: number): CommonType {
  return TYPE_BY_OID.get(oid) ?? "text";
}

/** Un campo de resultado, con lo único que se necesita de él. */
export interface ResultField {
  readonly name: string;
  readonly dataTypeID: number;
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.name, type: commonTypeOfOid(field.dataTypeID) }));
}

/** Un `bytea` escrito en hexadecimal (`\x0102`) a bytes. */
function bytesOf(text: string): Uint8Array {
  if (!text.startsWith("\\x")) {
    // La salida `escape` no se pide: si llegara, es un error del conector, no de los datos.
    throw new TypeError("A binary value did not come in hexadecimal form");
  }
  return Uint8Array.from(Buffer.from(text.slice(2), "hex"));
}

/** Un valor tal como lo escribe Postgres en texto a la forma única de su tipo común. */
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

/** Convierte las filas que llegaron como texto, una por una, según el tipo de cada columna. */
export function createRowConverter(
  columns: readonly ColumnInfo[],
): (raw: readonly (string | null)[]) => readonly CommonValue[] {
  return (raw) =>
    columns.map((column, index) => {
      const text = raw[index];
      return text === null || text === undefined ? null : convert(column.type, text);
    });
}

/** El valor de un parámetro como texto, que es como Postgres lo recibe y lo tipa por su lugar. */
export function paramText(param: QueryParam): string | null {
  const { value } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/**
 * Un lector de tipos que no convierte nada: deja cada valor como texto. Se le pasa a cada
 * consulta para que la librería no interprete fechas ni números por su cuenta.
 */
export const RAW_TEXT_TYPES = {
  getTypeParser: () => (value: string) => value,
};
