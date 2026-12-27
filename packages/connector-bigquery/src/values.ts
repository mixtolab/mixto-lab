/**
 * Cómo se llevan los tipos de la bodega a los diez tipos comunes del contrato, y los valores de
 * un lado al otro.
 *
 * Las filas llegan por la API en JSON, con cada valor escrito como texto: así un entero grande,
 * un decimal o una fecha no pasan por un número de máquina. Los instantes se piden como
 * microsegundos enteros (`useInt64Timestamp`) para no perder la fracción. Aquí se convierte cada
 * valor, por columna, a la forma única de su tipo.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type JsonValue,
  type QueryParam,
  toCommonValue,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { asRecord } from "./api";

/** Una columna del esquema que entrega la fuente. */
export interface SchemaField {
  readonly name: string;
  readonly type: string;
  readonly mode: string;
  readonly fields: readonly SchemaField[];
}

/** Lee el esquema de una respuesta de la fuente. Lo que no calza queda como texto sin nombre. */
export function schemaFieldsOf(schema: unknown): SchemaField[] {
  const list = asRecord(schema)?.fields;
  if (!Array.isArray(list)) return [];
  return list.map((raw: unknown): SchemaField => {
    const field = asRecord(raw);
    return {
      name: typeof field?.name === "string" ? field.name : "",
      type: typeof field?.type === "string" ? field.type.toUpperCase() : "STRING",
      mode: typeof field?.mode === "string" ? field.mode.toUpperCase() : "NULLABLE",
      fields: schemaFieldsOf(field),
    };
  });
}

const STRUCT_TYPES = new Set(["RECORD", "STRUCT"]);

/** El tipo común de una columna. Un arreglo o un registro llega como JSON. */
export function commonTypeOf(field: SchemaField): CommonType {
  if (field.mode === "REPEATED" || STRUCT_TYPES.has(field.type)) return "json";
  switch (field.type) {
    case "INTEGER":
    case "INT64":
      return "integer";
    case "FLOAT":
    case "FLOAT64":
      return "float";
    case "NUMERIC":
    case "BIGNUMERIC":
    case "DECIMAL":
    case "BIGDECIMAL":
      return "decimal";
    case "BOOLEAN":
    case "BOOL":
      return "boolean";
    case "DATE":
      return "date";
    case "DATETIME":
    case "TIMESTAMP":
      return "datetime";
    case "TIME":
      return "time";
    case "JSON":
      return "json";
    case "BYTES":
      return "binary";
    default:
      // Texto, geografía, intervalos y rangos: tal como los escribe la fuente.
      return "text";
  }
}

export function columnOf(field: SchemaField): ColumnInfo {
  return {
    name: field.name,
    type: commonTypeOf(field),
    sourceType: field.mode === "REPEATED" ? `ARRAY<${field.type}>` : field.type,
    nullable: field.mode !== "REQUIRED",
  };
}

// ── Valores ────────────────────────────────────────────────────────────────────────────

/** Los instantes que la fuente admite: de 0001-01-01 a 9999-12-31, en microsegundos. */
const MIN_MICROS = -62_135_596_800_000_000n;
const MAX_MICROS = 253_402_300_799_999_999n;

/** Microsegundos desde 1970 a un instante en UTC. Fuera de rango, nulo. */
export function instantOf(micros: bigint): string | null {
  if (micros < MIN_MICROS || micros > MAX_MICROS) return null;
  let seconds = micros / 1_000_000n;
  let fraction = micros % 1_000_000n;
  if (fraction < 0n) {
    fraction += 1_000_000n;
    seconds -= 1n;
  }
  const text = new Date(Number(seconds) * 1000).toISOString().replace(/\.000Z$/, "");
  const digits =
    fraction === 0n ? "" : `.${fraction.toString().padStart(6, "0").replace(/0+$/, "")}`;
  return `${text}${digits}Z`;
}

function timestampOf(raw: string): CommonValue<"datetime"> {
  if (/^-?\d+$/.test(raw)) {
    const instant = instantOf(BigInt(raw));
    return instant === null ? null : toCommonValue("datetime", instant);
  }
  // Una versión de la API que escribe segundos con decimales (`1.7E9`).
  const seconds = Number(raw);
  if (!Number.isFinite(seconds)) return null;
  const instant = instantOf(BigInt(Math.round(seconds * 1_000_000)));
  return instant === null ? null : toCommonValue("datetime", instant);
}

function jsonOf(raw: string): CommonValue<"json"> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Un JSON que la fuente entrega mal escrito no se puede representar: llega como nulo.
    return null;
  }
  return toCommonValue("json", parsed);
}

function invalidCell(): AppError {
  return new AppError("internal", "The source returned a value that does not fit its column", {
    details: { reason: "invalid_cell" },
  });
}

/** Un valor escalar tal como lo escribe la fuente, a su tipo común. */
function scalarOf(field: SchemaField, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw invalidCell();
  switch (field.type) {
    case "INTEGER":
    case "INT64":
      return toCommonValue("integer", raw);
    case "FLOAT":
    case "FLOAT64":
      return toCommonValue("float", raw);
    case "NUMERIC":
    case "BIGNUMERIC":
    case "DECIMAL":
    case "BIGDECIMAL":
      return toCommonValue("decimal", raw);
    case "BOOLEAN":
    case "BOOL":
      if (raw === "true") return true;
      if (raw === "false") return false;
      throw invalidCell();
    case "DATE":
      return toCommonValue("date", raw);
    case "DATETIME":
      return toCommonValue("datetime", raw);
    case "TIMESTAMP":
      return timestampOf(raw);
    case "TIME":
      return toCommonValue("time", raw);
    case "JSON":
      return jsonOf(raw);
    case "BYTES":
      return toCommonValue("binary", raw);
    default:
      return raw;
  }
}

/** Un valor con su forma de JSON: lo que va dentro de un arreglo o de un registro. */
function nestedOf(field: SchemaField, raw: unknown): JsonValue {
  if (raw === null || raw === undefined) return null;
  if (field.mode === "REPEATED") {
    if (!Array.isArray(raw)) throw invalidCell();
    const element: SchemaField = { ...field, mode: "NULLABLE" };
    return raw.map((item: unknown) => nestedOf(element, asRecord(item)?.v));
  }
  if (STRUCT_TYPES.has(field.type)) {
    const cells = asRecord(raw)?.f;
    if (!Array.isArray(cells)) throw invalidCell();
    const record: Record<string, JsonValue> = {};
    field.fields.forEach((inner, index) => {
      record[inner.name] = nestedOf(inner, asRecord(cells[index])?.v);
    });
    return record;
  }
  return scalarOf(field, raw) as JsonValue;
}

/** Una celda de una fila (`{ v: ... }`) a su valor común. */
export function cellOf(field: SchemaField, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  if (field.mode === "REPEATED" || STRUCT_TYPES.has(field.type)) return nestedOf(field, raw);
  return scalarOf(field, raw);
}

/** Convierte las filas de una página, tal como llegan, a filas de tipos comunes. */
export function rowsOf(
  fields: readonly SchemaField[],
  rows: unknown,
): readonly (readonly CommonValue[])[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((row: unknown) => {
    const cells = asRecord(row)?.f;
    if (!Array.isArray(cells) || cells.length !== fields.length) throw invalidCell();
    return fields.map((field, index) => cellOf(field, asRecord(cells[index])?.v));
  });
}

// ── Parámetros ─────────────────────────────────────────────────────────────────────────

/** Una cifra de un decimal cabe en el tipo corto de la fuente: 29 enteras y 9 decimales. */
const NUMERIC_SHAPE = /^-?\d{1,29}(?:\.\d{1,9})?$/;

/** El tipo de la fuente para un parámetro. */
export function parameterTypeOf(param: QueryParam): string {
  switch (param.type) {
    case "text":
      return "STRING";
    case "integer":
      return "INT64";
    case "decimal":
      return typeof param.value === "string" && NUMERIC_SHAPE.test(param.value)
        ? "NUMERIC"
        : "BIGNUMERIC";
    case "float":
      return "FLOAT64";
    case "boolean":
      return "BOOL";
    case "date":
      return "DATE";
    case "datetime":
      // Con `Z` es un instante; sin ella, una hora de reloj sin zona.
      return typeof param.value === "string" && param.value.endsWith("Z")
        ? "TIMESTAMP"
        : "DATETIME";
    case "time":
      return "TIME";
  }
}

/** El valor de un parámetro como lo recibe la fuente: texto, o nulo. */
function parameterValueOf(param: QueryParam): string | null {
  const { value } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** Un parámetro de la consulta, en el orden de sus marcas `?`. */
export function queryParameterOf(param: QueryParam) {
  return {
    parameterType: { type: parameterTypeOf(param) },
    parameterValue: { value: parameterValueOf(param) },
  };
}
