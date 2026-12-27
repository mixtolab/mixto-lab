/**
 * De la respuesta JSON a filas con columnas tipadas.
 *
 * - `parseJson` lee la respuesta sin perder enteros grandes: un entero que no cabe exacto en un
 *   número llega como `UnsafeInteger`, con sus dígitos. Antes cuenta sus valores: leer una
 *   respuesta ocupa en memoria mucho más que sus bytes, y lo que la acota es cuántos valores trae.
 * - `recordsAt` encuentra la lista de registros dentro de la respuesta.
 * - `planColumns` decide las columnas con los registros de la primera página: aplana los objetos
 *   anidados (`cliente.nombre`), y da a cada columna el tipo que traen sus valores, o el que la
 *   persona corrigió.
 * - `encodeRecord` arma una fila con ese plan. Una columna que no estaba en la primera página no
 *   está en el plan, y su valor se descarta; un valor que no cabe en el tipo de su columna es un
 *   error, no un valor nulo ni un corte en silencio. Lo mismo un campo que cambia de forma: un
 *   objeto que pasa a ser un valor suelto, o al revés.
 */

import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  isCommonType,
  type Row,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";

/** Tope de columnas de un recurso. Más que eso casi siempre es un registro mal elegido. */
export const MAX_COLUMNS = 500;

/**
 * Tope de valores de una respuesta, contados antes de leerla. Una respuesta de 15 MB hecha de
 * objetos vacíos ocupaba más de un gigabyte mientras se leía; en el tope, unos 150 MB en el peor
 * caso (medido con objetos vacíos y enteros grandes), y unos 35 MB sin enteros grandes.
 */
export const MAX_ANSWER_VALUES = 1_000_000;

/** Un entero de la respuesta que no cabe exacto en un número. */
export class UnsafeInteger {
  constructor(readonly digits: string) {}

  /** Lo que valdría si se hubiera leído como número: lo mismo que perdería cualquier lector. */
  toJSON(): number {
    return Number(this.digits);
  }
}

type Reviver = (
  this: unknown,
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;

const INTEGER_SOURCE = /^-?\d+$/;
/** Todo entero de menos de 16 cifras cabe exacto en un número: sin una corrida así, no hay grandes. */
const LONG_DIGITS = /\d{16}/;

const reviver: Reviver = (_key, value, context) => {
  if (
    typeof value === "number" &&
    !Number.isSafeInteger(value) &&
    context?.source !== undefined &&
    INTEGER_SOURCE.test(context.source)
  ) {
    return new UnsafeInteger(context.source);
  }
  return value;
};

/**
 * Cuántos valores trae un texto JSON, contados por arriba: cada objeto, cada lista y cada coma
 * fuera de un texto. Deja de contar al pasar `max`.
 */
function countValues(text: string, max: number): number {
  let count = 1;
  let inText = false;
  for (let at = 0; at < text.length && count <= max; at += 1) {
    const code = text.charCodeAt(at);
    if (inText) {
      // Una barra invertida escapa lo que sigue, también unas comillas.
      if (code === 0x5c) at += 1;
      else if (code === 0x22) inText = false;
    } else if (code === 0x22) {
      inText = true;
    } else if (code === 0x2c || code === 0x5b || code === 0x7b) {
      count += 1;
    }
  }
  return count;
}

/** Lee la respuesta como JSON. Un cuerpo vacío es `null`. */
export function parseJson(text: string, maxValues = MAX_ANSWER_VALUES): unknown {
  if (text.trim() === "") return null;
  if (countValues(text, maxValues) > maxValues) {
    throw new SourceError("limit_exceeded", "The answer has too many values", {
      sourceMessage: `the answer has more than ${maxValues} values`,
    });
  }
  try {
    // Revisar cada valor triplica la memoria al leer: solo se hace si puede haber enteros grandes.
    return LONG_DIGITS.test(text) ? JSON.parse(text, reviver) : JSON.parse(text);
  } catch {
    // El error de `JSON.parse` repite un trozo de la respuesta: no se guarda.
    throw new SourceError("configuration", "The service did not answer JSON");
  }
}

export type PlainObject = Record<string, unknown>;

export function isPlainObject(value: unknown): value is PlainObject {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof UnsafeInteger)
  );
}

function notFound(): SourceError {
  return new SourceError("configuration", "The records are not where the options say");
}

/** Lo que hay en una respuesta siguiendo estas claves, o `undefined` si el camino no existe. */
export function valueAt(root: unknown, keys: readonly string[]): unknown {
  let current: unknown = root;
  for (const key of keys) {
    if (Array.isArray(current)) {
      const at = /^\d+$/.test(key) ? Number(key) : -1;
      current = current[at];
    } else if (isPlainObject(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      return undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

/**
 * La lista de registros de una respuesta. Un camino que no existe, o que no lleva a una lista,
 * es un error de configuración; un `null` en el camino es una lista vacía. Cada registro tiene
 * que ser un objeto.
 */
export function recordsAt(root: unknown, keys: readonly string[]): PlainObject[] {
  if (root === null) return [];
  const found = keys.length === 0 ? root : valueAt(root, keys);
  if (found === null) return [];
  if (!Array.isArray(found)) throw notFound();
  const records: PlainObject[] = [];
  for (const record of found) {
    if (!isPlainObject(record)) {
      throw new SourceError("configuration", "Each record must be an object");
    }
    records.push(record);
  }
  return records;
}

// ── Aplanar ────────────────────────────────────────────────────────────────────────────

/**
 * Los valores de un registro, uno por columna. Un objeto anidado se aplana hasta `depth` niveles,
 * con el nombre de cada clave unido por puntos. No se aplana lo que está en `whole` (una columna
 * que la persona pidió como un solo valor, o que fue un valor suelto en la primera página), un
 * objeto vacío ni una lista. Si se pasa `nested`, anota ahí los nombres de los objetos aplanados.
 */
export function flattenRecord(
  record: PlainObject,
  depth: number,
  whole: ReadonlySet<string>,
  nested?: Set<string>,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (prefix: string | null, object: PlainObject, level: number): void => {
    for (const [key, value] of Object.entries(object)) {
      const name = prefix === null ? key : `${prefix}.${key}`;
      if (
        level < depth &&
        isPlainObject(value) &&
        Object.keys(value).length > 0 &&
        !whole.has(name)
      ) {
        nested?.add(name);
        walk(name, value, level + 1);
        continue;
      }
      if (out.has(name)) {
        throw new SourceError("configuration", "Two fields of a record end up as the same column");
      }
      out.set(name, value);
    }
  };
  walk(null, record, 0);
  return out;
}

// ── Tipos ──────────────────────────────────────────────────────────────────────────────

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_TEXT =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

type Kind = "boolean" | "integer" | "float" | "date" | "datetime" | "text" | "json";
/**
 * Lo que se ve en una columna además de su tipo: un texto con forma de fecha que nombra una que
 * no existe (`0000-00-00`), y un objeto o una lista vacíos, que son JSON salvo donde el campo
 * es un objeto aplanado en columnas.
 */
type Seen = Kind | "unreal_date" | "unreal_datetime" | "empty";

/** Si un texto con forma de fecha nombra una que existe. */
function isRealMoment(type: "date" | "datetime", value: string): boolean {
  try {
    return toCommonValue(type, value) !== null;
  } catch {
    return false;
  }
}

function kindOf(value: unknown): Seen | null {
  if (value === null || value === undefined) return null;
  if (isEmptyValue(value)) return "empty";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isSafeInteger(value) ? "integer" : "float";
  if (value instanceof UnsafeInteger) return "integer";
  if (typeof value === "string") {
    if (DATE_TEXT.test(value)) return isRealMoment("date", value) ? "date" : "unreal_date";
    if (DATETIME_TEXT.test(value)) {
      return isRealMoment("datetime", value) ? "datetime" : "unreal_datetime";
    }
    return "text";
  }
  return "json";
}

/**
 * El tipo que cubre todo lo visto en una columna: el mismo si todos coinciden, flotante si se
 * mezclan enteros y flotantes, JSON si hay objetos o listas, y texto en cualquier otro caso. Una
 * fecha que no existe no dice nada en una columna de fechas de su misma forma (llega nula, como
 * todo lo que el tipo no puede representar); en cualquier otra, es texto. Una hora que no existe
 * (`25:00:00`, `23:59:60.5`) cuenta igual al elegir el tipo, pero en una columna de fechas no
 * llega nula: la lectura falla con un error que nombra la columna (ADR 0066, punto 10).
 */
function unify(seen: ReadonlySet<Seen>): CommonType {
  const kinds = new Set<Kind>();
  for (const kind of seen) {
    if (kind === "unreal_date") kinds.add(seen.has("date") ? "date" : "text");
    else if (kind === "unreal_datetime") kinds.add(seen.has("datetime") ? "datetime" : "text");
    else if (kind === "empty") kinds.add("json");
    else kinds.add(kind);
  }
  const [only] = kinds;
  if (kinds.size === 0) return "text";
  if (kinds.size === 1 && only !== undefined) return only;
  if (kinds.has("json")) return "json";
  if (kinds.size === 2 && kinds.has("integer") && kinds.has("float")) return "float";
  return "text";
}

/** Un registro leído con el plan de columnas de su recurso. */
export interface ColumnPlan {
  readonly columns: readonly ColumnInfo[];
  readonly depth: number;
  /**
   * Las columnas que se leen enteras, sin aplanar: las corregidas y las que fueron un valor
   * suelto en la primera página. Un objeto que llega ahí después se lee con el tipo de la columna.
   */
  readonly whole: ReadonlySet<string>;
  /** Los campos que en la primera página fueron siempre objetos y se aplanaron en columnas. */
  readonly nested: ReadonlySet<string>;
}

export type TypeOverrides = Readonly<Record<string, CommonType>>;

/**
 * Las columnas de un recurso a partir de los registros de su primera página. Van en el orden en
 * que aparecen. Una columna corregida que no aparece en esa página se suma igual, al final, con
 * el tipo pedido: así también se recoge un campo que solo trae alguna página.
 */
export function planColumns(
  records: readonly PlainObject[],
  depth: number,
  overrides: TypeOverrides,
): ColumnPlan {
  const corrected = new Set(Object.keys(overrides));
  const nested = new Set<string>();
  const seen = new Map<string, Set<Seen>>();
  for (const record of records) {
    for (const [name, value] of flattenRecord(record, depth, corrected, nested)) {
      let kinds = seen.get(name);
      if (!kinds) {
        kinds = new Set();
        seen.set(name, kinds);
        if (seen.size > MAX_COLUMNS) {
          throw new SourceError("limit_exceeded", "The records have too many columns");
        }
      }
      const kind = kindOf(value);
      if (kind !== null) kinds.add(kind);
    }
  }
  const columns: ColumnInfo[] = [];
  for (const [name, kinds] of seen) {
    // Un objeto que en algún registro viene nulo o vacío ya tiene sus columnas: eso no suma otra.
    if (nested.has(name) && [...kinds].every((kind) => kind === "empty")) continue;
    const wanted = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
    columns.push({ name, type: wanted ?? unify(kinds) });
  }
  for (const [name, type] of Object.entries(overrides)) {
    if (!seen.has(name)) columns.push({ name, type });
  }
  if (columns.length > MAX_COLUMNS) {
    throw new SourceError("limit_exceeded", "The records have too many columns");
  }
  // Un campo que en la primera página fue a veces objeto y a veces valor suelto es columna y se
  // sigue aplanando: los dos casos ya tienen dónde ir.
  const whole = new Set(corrected);
  const names = new Set(columns.map((column) => column.name));
  for (const name of names) if (!nested.has(name)) whole.add(name);
  const onlyObjects = new Set([...nested].filter((name) => !names.has(name)));
  return { columns, depth, whole, nested: onlyObjects };
}

/** Los tipos corregidos que llegan en una lectura, ya revisados. */
export function overridesOf(raw: Readonly<Record<string, unknown>> | undefined): TypeOverrides {
  const checked: Record<string, CommonType> = {};
  for (const [name, type] of Object.entries(raw ?? {})) {
    if (!isCommonType(type)) {
      throw new SourceError("configuration", "A corrected column type is not a known type");
    }
    checked[name] = type;
  }
  return checked;
}

// ── Valores ────────────────────────────────────────────────────────────────────────────

function cannotRead(name: string, type: CommonType): SourceError {
  // El mensaje es fijo. El de la fuente nombra la columna, nunca el valor.
  return new SourceError("configuration", "A column cannot be read as its type", {
    sourceMessage: `column "${name}" cannot be read as ${type}`,
  });
}

function asText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw instanceof UnsafeInteger) return raw.digits;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return JSON.stringify(raw) ?? "null";
}

function convert(type: CommonType, raw: unknown): CommonValue {
  if (type === "text") return asText(raw);
  if (type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return toCommonValue("boolean", raw);
  }
  if (raw instanceof UnsafeInteger) {
    if (type === "integer" || type === "decimal") return toCommonValue(type, raw.digits);
    if (type === "float") return toCommonValue("float", Number(raw.digits));
    return toCommonValue(type, raw.toJSON());
  }
  return toCommonValue(type, raw);
}

/** Un valor de la respuesta en la forma única del tipo de su columna. */
export function coerce(name: string, type: CommonType, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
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

/** Un valor que no trae nada: nulo, un objeto vacío o una lista vacía. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isPlainObject(value) && Object.keys(value).length === 0;
}

/** Una fila con un valor por columna del plan. */
export function encodeRecord(record: PlainObject, plan: ColumnPlan): Row {
  const values = flattenRecord(record, plan.depth, plan.whole);
  for (const [name, value] of values) {
    // Fue un objeto aplanado en columnas y ahora es otra cosa: esas columnas no tienen de dónde
    // salir. Es un error, como un valor que no cabe en su tipo, y no columnas nulas en silencio.
    if (plan.nested.has(name) && !isEmptyValue(value)) {
      throw new SourceError("configuration", "A field of the records changed shape", {
        sourceMessage: `field "${name}" was an object in the first page`,
      });
    }
  }
  return plan.columns.map((column) => coerce(column.name, column.type, values.get(column.name)));
}
