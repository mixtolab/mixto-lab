/**
 * Los tipos y los valores del almacén en Postgres, en los dos sentidos:
 * - Al cargar, cada tipo común va a un tipo de Postgres, y cada valor viaja como texto dentro de
 *   un arreglo (un parámetro por columna, nunca pegado en la consulta) y se convierte en la base.
 * - Al leer, cada tipo de Postgres que se reconoce vuelve a su tipo común, y lo demás llega como
 *   texto, tal como lo escribe la base.
 *
 * La lectura sigue la misma tabla que el conector de Postgres (ADR 0026): los resultados llegan
 * como texto y se convierten aquí, así un entero grande, un decimal o una fecha llegan en la forma
 * única de su tipo. No se comparte el código porque el almacén es parte de la instalación y no
 * depende de un conector.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  isCommonValue,
  type QueryParam,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";

// ── Al leer ────────────────────────────────────────────────────────────────────────────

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

export function commonTypeOfOid(oid: number): CommonType {
  return TYPE_BY_OID.get(oid) ?? "text";
}

export interface ResultField {
  readonly name: string;
  readonly dataTypeID: number;
}

export function columnsOf(fields: readonly ResultField[]): ColumnInfo[] {
  return fields.map((field) => ({ name: field.name, type: commonTypeOfOid(field.dataTypeID) }));
}

function convert(type: CommonType, text: string): CommonValue {
  switch (type) {
    case "text":
      return text;
    case "boolean":
      return text === "t" || text === "true";
    case "binary":
      // La sesión pide los binarios en hexadecimal (`\x0102`).
      if (!text.startsWith("\\x")) throw new TypeError("A binary value did not come in hex");
      return toCommonValue("binary", Uint8Array.from(Buffer.from(text.slice(2), "hex")));
    case "json":
      return toCommonValue("json", JSON.parse(text));
    default:
      return toCommonValue(type, text);
  }
}

/** Convierte una fila que llegó como texto, según el tipo de cada columna. */
export function createRowConverter(
  columns: readonly ColumnInfo[],
): (raw: readonly (string | null)[]) => readonly CommonValue[] {
  return (raw) =>
    columns.map((column, index) => {
      const text = raw[index];
      return text === null || text === undefined ? null : convert(column.type, text);
    });
}

/** El valor de un parámetro como texto: Postgres le da el tipo por el lugar donde aparece. */
export function paramText(param: QueryParam): string | null {
  const { value } = param;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** Un lector de tipos que deja cada valor como texto: la librería no interpreta nada. */
export const RAW_TEXT_TYPES = {
  getTypeParser: () => (value: string) => value,
};

// ── Al cargar ──────────────────────────────────────────────────────────────────────────

/** Cómo guarda el almacén un tipo común: el tipo de la columna y cómo se convierte el texto. */
export interface StorageType {
  readonly sourceType: string;
  /** La expresión que lleva el texto de la columna `ref` a su tipo. */
  readonly cast: (ref: string) => string;
}

const plain = (sourceType: string): StorageType => ({
  sourceType,
  cast: (ref) => `${ref}::${sourceType}`,
});

/**
 * Los tipos de Postgres de cada tipo común. Las fechas y horas van aparte: tienen dos formas.
 * Las fechas, horas y fechas con hora guardan hasta el microsegundo; lo más fino se redondea.
 */
export const STORAGE: Readonly<Record<Exclude<CommonType, "datetime">, StorageType>> = {
  text: plain("text"),
  // Un entero que no cabe en 64 bits hace fallar la carga: se declara como decimal.
  integer: plain("bigint"),
  decimal: plain("numeric"),
  float: plain("double precision"),
  boolean: plain("boolean"),
  date: plain("date"),
  time: plain("time without time zone"),
  json: plain("jsonb"),
  binary: { sourceType: "bytea", cast: (ref) => `decode(${ref}, 'base64')` },
};

/** Una fecha y hora que es un instante (termina en `Z`, ADR 0022). */
export const INSTANT = plain("timestamp with time zone");
/** Una fecha y hora sin zona: la hora de un lugar que no se dice. */
export const LOCAL_DATETIME = plain("timestamp without time zone");

/**
 * Una columna de fechas y horas guarda una de las dos formas, la de su primer valor, para
 * devolver cada valor igual que llegó.
 */
export const isInstant = (value: string): boolean => value.endsWith("Z");

/**
 * Un valor que no cabe en su columna. La clase es de configuración: se arregla eligiendo otro
 * tipo para la columna. Dice la columna por su posición, nunca por su nombre ni su valor.
 */
export function doesNotFit(column: number, why: string): SourceError {
  return new SourceError("configuration", "A value does not fit the type of its column", {
    sourceMessage: `Column ${column + 1}: ${why}`,
  });
}

/** Por qué la base no aceptó un valor, por su código (los de la clase 22). */
const REJECTIONS: Readonly<Record<string, string>> = {
  "22003": "a number is out of range",
  "22008": "a date or time is out of range",
  "22007": "a date or time does not have a valid form",
  "22P02": "a value does not have the form of its type",
  "22021": "a text has a character the store cannot keep",
  "22P05": "a text has a character the store cannot keep",
};

/**
 * Un valor que la base no aceptó para su tipo (un entero fuera de rango, un año cero). El mensaje
 * de la base repite el valor entre comillas, y este detalle se guarda en la cuenta de la tabla y
 * viaja a quien cargó: por eso lleva la clase de la falla, por su código, y no ese mensaje.
 */
export function rejectedValue(state: string): SourceError {
  const why = REJECTIONS[state] ?? "it does not fit the type of its column";
  return new SourceError("configuration", "A value does not fit the type of its column", {
    sourceMessage: `the store rejected a value: ${why} (${state})`,
  });
}

/**
 * Los últimos instantes del año 9999 que el almacén redondea hacia arriba: guarda hasta el
 * microsegundo, y desde `23:59:59.9999995` el redondeo cruza al año 10000. Postgres lo acepta, pero
 * el tipo común no llega ahí y la lectura lo devolvería nulo, sin aviso. Se rechaza al cargar, con
 * error que se ve (ADR 0089).
 */
const ROUNDS_PAST_LAST_YEAR = /^9999-12-31T23:59:59\.999999[5-9]/;

/**
 * El texto con que viaja un valor, ya comprobado contra su tipo. Lo que no tiene la forma común
 * de su tipo es una falla de quien entrega las filas (un conector), no de los datos: sale como
 * error interno, sin el valor. La forma de las fechas y horas la revisa quien carga.
 */
export function storageText(
  type: CommonType,
  column: number,
  value: CommonValue | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (!isCommonValue(type, value)) {
    throw new AppError("internal", "A row to load does not have the common form of its type", {
      details: { reason: "invalid_rows", column },
    });
  }
  switch (type) {
    case "text": {
      const text = String(value);
      // Un texto de Postgres no puede llevar el carácter nulo.
      if (text.includes("\u0000")) throw doesNotFit(column, "text with a NUL character");
      return text;
    }
    case "json": {
      const text = JSON.stringify(value);
      if (text.includes("\\u0000")) throw doesNotFit(column, "JSON with a NUL character");
      return text;
    }
    case "boolean":
      return value === true ? "true" : "false";
    case "datetime": {
      const text = String(value);
      if (ROUNDS_PAST_LAST_YEAR.test(text)) {
        throw doesNotFit(column, "a date and time that rounds up to the year 10000");
      }
      return text;
    }
    default:
      return String(value);
  }
}
