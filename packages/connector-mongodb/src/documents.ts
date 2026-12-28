/**
 * De documentos de MongoDB a filas con columnas tipadas.
 *
 * - `ColumnPlanner` mira documentos de a uno y anota qué campos traen y de qué tipo. No guarda
 *   ninguno: se puede mirar una colección entera sin tenerla en memoria.
 * - `ColumnPlan` son las columnas que salieron: aplana los documentos anidados (`cliente.nombre`) y da
 *   a cada columna el tipo que cubre todo lo visto, o el que la persona corrigió.
 * - `encodeDocument` arma una fila. Un valor que no cabe en el tipo de su columna es un error, no un
 *   nulo en silencio; un campo que no está en el plan, lo que diga la opción de la persona.
 *
 * MongoDB sí dice el tipo de cada valor, así que un texto con forma de fecha se queda como texto: no
 * se adivina.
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

/** Tope de columnas de una colección. Más que eso casi siempre son claves que en realidad son datos. */
export const MAX_COLUMNS = 500;
const MAX_JSON_DEPTH = 200;

/** Lee un documento sin perder el tipo de sus números. */
export function decodeDocument(bytes: Uint8Array): PlainDocument {
  try {
    return BSON.deserialize(bytes, {
      promoteValues: false,
      promoteBuffers: false,
      promoteLongs: false,
      // Sin esto llega como la del lenguaje, que por fuera es un documento vacío.
      bsonRegExp: true,
    });
  } catch (error) {
    throw new SourceError("configuration", "A document of the collection cannot be read", {
      sourceMessage: error instanceof Error ? error.message : "invalid document",
    });
  }
}

/** Un documento anidado, y no un valor propio de MongoDB ni una lista. */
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

/** Un valor que no trae nada: nulo, un documento vacío o una lista vacía. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isPlainDocument(value) && Object.keys(value).length === 0;
}

// ── Aplanar ────────────────────────────────────────────────────────────────────────────

/**
 * Los valores de un documento, uno por columna, con el nombre de cada clave unido por puntos. No se
 * aplana lo que está en `whole` (una columna que se lee entera), un documento vacío ni una lista. Si
 * se pasa `nested`, anota ahí los nombres de los documentos aplanados.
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

// ── Tipos ──────────────────────────────────────────────────────────────────────────────

/** Lo que se ve en una columna. `wide` es un entero que no cabe exacto en un número de la máquina. */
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

/** Qué es un valor, y cómo se llama su tipo en la fuente. */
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
  // `Timestamp` es una clase hija de `Long`, pero no es un número: es una marca interna.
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
 * El tipo que cubre todo lo visto en una columna: el mismo si todos coinciden, un número si son todos
 * números, JSON si hay documentos o listas, y texto en cualquier otro caso. Un entero largo junto a
 * un número con coma flotante pasa a decimal: como flotante perdería cifras sin avisar.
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

/** Los tipos corregidos que llegan en una lectura, ya revisados. */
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

/** Las columnas de una lectura. */
export interface ColumnPlan {
  readonly columns: readonly ColumnInfo[];
  readonly depth: number;
  /** Las columnas que se leen enteras, sin aplanar lo que traigan. */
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

/** Los nombres que tienen columnas adentro: con `cliente.nombre` en la lista, `cliente`. */
function parentsOf(names: Iterable<string>): Set<string> {
  const parents = new Set<string>();
  for (const name of names) {
    for (let dot = name.indexOf("."); dot > 0; dot = name.indexOf(".", dot + 1)) {
      parents.add(name.slice(0, dot));
    }
  }
  return parents;
}

/** Junta lo que traen los documentos y decide las columnas. Van en el orden en que aparecen. */
export class ColumnPlanner {
  private readonly fields = new Map<string, Field>();
  private readonly nested = new Set<string>();
  /**
   * Las corregidas que se leen enteras. Si además se corrigió una columna de adentro, no: el campo es
   * a veces un documento y a veces otra cosa, y sus documentos se siguen aplanando.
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
    // Todo documento tiene `_id`: una colección vacía es una tabla sin filas, no un error.
    if (this.fields.size === 0 && !Object.hasOwn(this.overrides, "_id")) {
      columns.push({ name: "_id", type: "text" });
    }
    for (const [name, { kinds, sourceTypes }] of this.fields) {
      const override = Object.hasOwn(this.overrides, name) ? this.overrides[name] : undefined;
      // Un documento que a veces viene nulo o vacío ya tiene sus columnas: eso no suma otra.
      const onlyEmpty = [...kinds].every((kind) => kind === "empty");
      if (override === undefined && this.nested.has(name) && onlyEmpty) continue;
      const sourceType = [...sourceTypes].sort().join(" | ").slice(0, 100);
      columns.push({
        name,
        type: override ?? unify(kinds),
        ...(sourceType === "" ? {} : { sourceType }),
      });
    }
    // Una columna corregida que no apareció se entrega igual, vacía: una tabla que ya se consulta no
    // pierde una columna porque hoy ningún documento la trae.
    for (const [name, type] of Object.entries(this.overrides)) {
      if (!this.fields.has(name)) columns.push({ name, type });
    }
    if (columns.length > MAX_COLUMNS) throw tooManyColumns();
    const names = new Set(columns.map((column) => column.name));
    // Un campo que fue a veces documento y a veces otra cosa es columna, y se sigue aplanando.
    const parents = parentsOf(names);
    const whole = new Set(
      [...names].filter(
        (name) => this.whole.has(name) || !(this.nested.has(name) || parents.has(name)),
      ),
    );
    return { columns, depth: this.depth, whole, names };
  }
}

// ── Valores ────────────────────────────────────────────────────────────────────────────

/**
 * Un valor como JSON corriente. Lo que JSON no tiene va como texto: un identificador, una fecha en
 * UTC, un decimal y un entero largo con todas sus cifras. Lo propio de MongoDB que no tiene otra forma
 * (una marca interna, una expresión regular) va como lo escribe su propio JSON.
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

const NUMBER_TEXT = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i;

/** Un número escrito de una sola forma: sus cifras sin ceros de sobra, y su exponente. */
function digitsOf(text: string): string | null {
  const match = NUMBER_TEXT.exec(text);
  if (!match) return null;
  const [, sign, whole = "", fraction = "", exponent = "0"] = match;
  const digits = (whole + fraction).replace(/^0+/, "");
  const short = digits.replace(/0+$/, "");
  if (short === "") return "0";
  const power = Number(exponent) - fraction.length + (digits.length - short.length);
  return `${sign === "-" ? "-" : ""}${short}e${power}`;
}

/** Si el valor vuelve con las mismas cifras después de pasar por un número con coma flotante. */
function fitsFloat(raw: unknown): boolean {
  const isLong = raw instanceof BSON.Long && !(raw instanceof BSON.Timestamp);
  if (!(typeof raw === "string" || isLong || raw instanceof BSON.Decimal128)) return true;
  const text = asText(raw);
  const digits = digitsOf(text);
  // Lo que no es un número (o es un infinito) lo resuelve la forma común de su tipo.
  return digits === null || digits === digitsOf(String(Number(text)));
}

function cannotRead(name: string, type: CommonType, why = ""): SourceError {
  // Nombra la columna, nunca el valor.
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
      // El día en UTC, que es como MongoDB guarda una fecha sin hora.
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

/** Un valor en la forma única del tipo de su columna. */
export function coerce(name: string, type: CommonType, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  if (type === "float" && !fitsFloat(raw)) {
    throw cannotRead(name, type, ": a value has more digits than it keeps; choose decimal");
  }
  try {
    return convert(type, raw);
  } catch (error) {
    // `toCommonValue` rechaza con un error interno lo que no tiene la forma de su tipo.
    if (error instanceof AppError && error.details.reason === "invalid_common_value") {
      throw cannotRead(name, type);
    }
    throw error;
  }
}

/** Una fila con un valor por columna del plan. */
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
