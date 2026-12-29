/**
 * How the warehouse types are carried to the ten common types of the contract, and the values from
 * one side to the other.
 *
 * The rows arrive through the API in JSON, with each value written as text: that way a large
 * integer, a decimal or a date do not go through a machine number. Instants are requested as
 * integer microseconds (`useInt64Timestamp`) so as not to lose the fraction. Here each value is
 * converted, per column, to the single form of its type.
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

/** A column of the schema the source delivers. */
export interface SchemaField {
  readonly name: string;
  readonly type: string;
  readonly mode: string;
  readonly fields: readonly SchemaField[];
}

/**
 * Reads the schema of a response of the source. What does not match is left as text without a name.
 */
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

/** The common type of a column. An array or a record arrives as JSON. */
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
      // Text, geography, intervals and ranges: just as the source writes them.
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

// ── Values ─────────────────────────────────────────────────────────────────────────────

/** The instants the source admits: from 0001-01-01 to 9999-12-31, in microseconds. */
const MIN_MICROS = -62_135_596_800_000_000n;
const MAX_MICROS = 253_402_300_799_999_999n;

/** Microseconds since 1970 to an instant in UTC. Out of range, null. */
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
  // A version of the API that writes seconds with decimals (`1.7E9`).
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
    // A JSON the source delivers badly written cannot be represented: it arrives as null.
    return null;
  }
  return toCommonValue("json", parsed);
}

function invalidCell(): AppError {
  return new AppError("internal", "The source returned a value that does not fit its column", {
    details: { reason: "invalid_cell" },
  });
}

/** A scalar value as the source writes it, to its common type. */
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

/** A value with its JSON shape: what goes inside an array or a record. */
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

/** A cell of a row (`{ v: ... }`) to its common value. */
export function cellOf(field: SchemaField, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  if (field.mode === "REPEATED" || STRUCT_TYPES.has(field.type)) return nestedOf(field, raw);
  return scalarOf(field, raw);
}

/** Converts the rows of a page, as they arrive, into rows of common types. */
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

// ── Parameters ─────────────────────────────────────────────────────────────────────────

/** A figure of a decimal fits in the short type of the source: 29 integer digits and 9 decimals. */
const NUMERIC_SHAPE = /^-?\d{1,29}(?:\.\d{1,9})?$/;

/** The source type for a parameter. */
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
      // With `Z` it is an instant; without it, a clock time without a zone.
      return typeof param.value === "string" && param.value.endsWith("Z")
        ? "TIMESTAMP"
        : "DATETIME";
    case "time":
      return "TIME";
  }
}

/** The value of a parameter as the source receives it: text, or null. */
function parameterValueOf(param: QueryParam): string | null {
  const { value } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** A query parameter, in the order of its `?` placeholders. */
export function queryParameterOf(param: QueryParam) {
  return {
    parameterType: { type: parameterTypeOf(param) },
    parameterValue: { value: parameterValueOf(param) },
  };
}
