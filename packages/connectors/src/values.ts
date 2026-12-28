/**
 * Los diez tipos comunes. Cada conector traduce los tipos de su fuente a estos diez, y todo lo
 * que viene después (motor, caché, widgets, agente) solo conoce estos.
 *
 * Cada tipo tiene una sola forma de viajar, que cabe en JSON sin perder nada:
 *
 * | Tipo       | Cómo viaja                                                                  |
 * | ---------- | --------------------------------------------------------------------------- |
 * | `text`     | Texto.                                                                      |
 * | `integer`  | Número si cabe exacto (hasta 2^53 - 1); si no, texto con sus dígitos.       |
 * | `decimal`  | Siempre texto, en notación corriente: `-1234.5600`. Conserva sus decimales. |
 * | `float`    | Número.                                                                     |
 * | `boolean`  | `true` o `false`.                                                           |
 * | `date`     | `AAAA-MM-DD`.                                                               |
 * | `datetime` | `AAAA-MM-DDTHH:mm:ss[.fracción]`, con `Z` al final si es un instante.       |
 * | `time`     | `HH:mm:ss[.fracción]`, de `00:00:00` a `24:00:00`, el fin del día.          |
 * | `json`     | Un valor JSON: objeto, lista, texto, número o booleano.                     |
 * | `binary`   | Texto en base64.                                                            |
 *
 * Reglas que valen para todos:
 * - Cualquier tipo puede traer `null`.
 * - Un `datetime` con `Z` es un instante (la fuente sabe en qué zona ocurrió) y siempre viaja
 *   en UTC. Sin `Z` es una hora de reloj sin zona: se muestra tal cual, sin convertir.
 * - Lo que el tipo no puede representar llega como `null`: NaN, infinitos, fechas fuera de los
 *   años 0001 a 9999, números de más de mil dígitos y un JSON con más de 64 niveles.
 * - Una hora que no existe no es de esos: `25:00:00`, `10:61:00` o lo que pasa de `24:00:00`
 *   (`23:59:60.5`) es un error, como en Postgres, y nunca un nulo (el equipo, 21-nov-2026).
 * - La fracción de segundo no lleva ceros al final, así cada instante se escribe de una sola
 *   forma.
 *
 * `toCommonValue` convierte lo que entrega una librería de la fuente a esa forma. Si recibe algo
 * que no corresponde al tipo, lanza un error interno: es una falla del conector, no de los
 * datos. Una hora que no existe lanza el mismo error: el conector que lee de una fuente con horas
 * más anchas que un día (una duración) las declara como texto. El error nunca incluye el valor,
 * porque es dato de la fuente.
 */
import { AppError } from "@mixto/core";

export const COMMON_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
  "json",
  "binary",
] as const;

export type CommonType = (typeof COMMON_TYPES)[number];

export function isCommonType(value: unknown): value is CommonType {
  return typeof value === "string" && (COMMON_TYPES as readonly string[]).includes(value);
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Cómo viaja un valor de cada tipo cuando no es nulo. */
export interface CommonValueByType {
  text: string;
  integer: number | string;
  decimal: string;
  float: number;
  boolean: boolean;
  date: string;
  datetime: string;
  time: string;
  json: JsonValue;
  binary: string;
}

/** Un valor de un tipo común, o `null`. */
export type CommonValue<T extends CommonType = CommonType> = CommonValueByType[T] | null;

/** Una fila: un valor por columna, en el orden de las columnas. */
export type Row = readonly CommonValue[];

/** Una columna de un resultado o de un recurso del catálogo. */
export interface ColumnInfo {
  /** Nombre tal como lo da la fuente. Puede repetirse: las filas van por posición. */
  readonly name: string;
  readonly type: CommonType;
  /** Nombre del tipo en la fuente, solo para mostrar: `numeric(18,4)`. */
  readonly sourceType?: string;
  /** Si la fuente dice que la columna admite nulos. Sin dato, se supone que sí. */
  readonly nullable?: boolean;
}

/** Tope de dígitos de un entero o un decimal. Más que eso llega como nulo. */
export const MAX_NUMBER_DIGITS = 1000;
/** Tope del exponente al leer notación científica, para no armar textos enormes. */
const MAX_EXPONENT = 10_000;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** Formas en que las fuentes escriben lo que no es un número o una fecha finita. */
const NON_FINITE = /^[+-]?(?:nan|inf|infinity)$/i;
const INTEGER_TEXT = /^[+-]?\d+$/;
const DECIMAL_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;
// Con el punto y las cifras que lo siguen en un grupo aparte: con `\d+\.?\d*` el motor reparte las
// cifras de todas las formas posibles antes de decir que no, y un texto largo lo traba (ADR 0231).
const FLOAT_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const DATE_TEXT = /^(\d{4,})-(\d{2})-(\d{2})( BC)?$/;
const ZONE = "(Z|z|UTC|[+-]\\d{2}(?::?\\d{2}(?::?\\d{2})?)?)";
const DATETIME_TEXT = new RegExp(
  `^(\\d{4,})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,9}))?)?(?: ?${ZONE})?( BC)?$`,
);
const TIME_TEXT = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?$/;
const BASE64_TEXT = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const CANONICAL_BIG_INTEGER = /^-?[1-9]\d{15,}$/;
const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CANONICAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CANONICAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z?$/;
const CANONICAL_TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?$/;

/** Qué llegó, sin decir el valor: el valor es dato de la fuente y no va en un error. */
function describe(raw: unknown): string {
  if (raw === null) return "null";
  if (typeof raw !== "object") return typeof raw;
  const name = Object.getPrototypeOf(raw)?.constructor?.name;
  return typeof name === "string" && name !== "" ? name : "object";
}

function invalid(type: CommonType, raw: unknown): AppError {
  return new AppError(
    "internal",
    `A connector produced a value that is not a valid ${type} (got ${describe(raw)})`,
    { details: { reason: "invalid_common_value", type } },
  );
}

// ── Números ────────────────────────────────────────────────────────────────────────────

function integerFromBigInt(value: bigint): number | string {
  return value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value.toString();
}

/** El primer entero que ya no cabe en el tope: un 1 seguido de `MAX_NUMBER_DIGITS` ceros. */
const DIGIT_LIMIT = 10n ** BigInt(MAX_NUMBER_DIGITS);

/**
 * Dice si un entero cabe en el tope de dígitos. Lo compara con la cota en vez de escribirlo para
 * contar: escribir un entero enorme es justo el trabajo que el tope evita.
 */
function withinDigitLimit(value: bigint): boolean {
  return value < DIGIT_LIMIT && value > -DIGIT_LIMIT;
}

function toInteger(raw: unknown): number | string | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    // Un número que ya no cabe exacto perdió dígitos antes de llegar: el conector debe
    // entregar los enteros grandes como texto o como bigint.
    if (!Number.isSafeInteger(raw)) throw invalid("integer", raw);
    return raw === 0 ? 0 : raw;
  }
  if (typeof raw === "bigint") return withinDigitLimit(raw) ? integerFromBigInt(raw) : null;
  if (typeof raw === "string") {
    if (NON_FINITE.test(raw)) return null;
    if (!INTEGER_TEXT.test(raw)) throw invalid("integer", raw);
    const digits = raw.replace(/^[+-]/, "");
    if (digits.length > MAX_NUMBER_DIGITS) return null;
    return integerFromBigInt(BigInt(raw.startsWith("+") ? digits : raw));
  }
  throw invalid("integer", raw);
}

/** Pasa un decimal en cualquier notación a la corriente: signo, dígitos y punto. */
function toDecimal(raw: unknown): string | null {
  if (typeof raw === "bigint") return withinDigitLimit(raw) ? raw.toString() : null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return toDecimal(String(raw));
  }
  if (typeof raw !== "string") throw invalid("decimal", raw);
  if (NON_FINITE.test(raw)) return null;
  const match = DECIMAL_TEXT.exec(raw);
  if (!match) throw invalid("decimal", raw);
  const [, sign = "", whole = "", fraction = "", exponentText] = match;
  const digits = whole + fraction;
  if (digits === "") throw invalid("decimal", raw);
  const exponent = exponentText === undefined ? 0 : Number(exponentText);
  if (Math.abs(exponent) > MAX_EXPONENT) return null;

  // Dónde queda el punto después de aplicar el exponente.
  const point = whole.length + exponent;
  let integerPart: string;
  let fractionPart: string;
  if (point <= 0) {
    integerPart = "0";
    fractionPart = "0".repeat(-point) + digits;
  } else if (point >= digits.length) {
    integerPart = digits + "0".repeat(point - digits.length);
    fractionPart = "";
  } else {
    integerPart = digits.slice(0, point);
    fractionPart = digits.slice(point);
  }
  integerPart = integerPart.replace(/^0+(?=\d)/, "");
  if (integerPart.length + fractionPart.length > MAX_NUMBER_DIGITS) return null;
  const text = fractionPart === "" ? integerPart : `${integerPart}.${fractionPart}`;
  // No existe el cero negativo.
  const negative = sign === "-" && /[1-9]/.test(text);
  return negative ? `-${text}` : text;
}

function toFloat(raw: unknown): number | null {
  if (typeof raw === "bigint") return toFloat(Number(raw));
  if (typeof raw === "string") {
    if (NON_FINITE.test(raw)) return null;
    if (!FLOAT_TEXT.test(raw)) throw invalid("float", raw);
    return toFloat(Number(raw));
  }
  if (typeof raw !== "number") throw invalid("float", raw);
  if (!Number.isFinite(raw)) return null;
  return raw === 0 ? 0 : raw;
}

// ── Fechas y horas ─────────────────────────────────────────────────────────────────────

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Una fecha que existe en el calendario, entre los años 0001 y 9999. */
function isCalendarDate(year: number, month: number, day: number): boolean {
  return (
    year >= 1 &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

/** La hora de reloj de todos los días: de 00:00:00 a 23:59:59. */
function isClockTime(hour: number, minute: number, second: number): boolean {
  return hour <= 23 && minute <= 59 && second <= 59;
}

/**
 * Lo que aceptan las fuentes (Postgres, ISO 8601) además de la hora de reloj: `24:00:00`, el fin
 * del día, y el segundo 60, el intercalar, que pasa al minuto siguiente con su fracción (ADR 0066,
 * 21-nov-2026). Como en Postgres, la hora escrita no pasa de `24:00:00`: `24:00:00.5` y
 * `23:59:60.5` no son valores, y `12:00:60.5` sí (`12:01:00.5`). Lo que no pasa esta prueba
 * (también `25:00:00` o `10:61:00`) es un error, no un nulo.
 */
function isWrittenClockTime(
  hour: number,
  minute: number,
  second: number,
  fraction: string,
): boolean {
  if (isClockTime(hour, minute, second)) return true;
  if (hour === 24) return minute === 0 && second === 0 && fraction === "";
  if (hour > 23 || minute > 59 || second !== 60) return false;
  // El segundo 60 del último minuto es el fin del día: con fracción quedaría más allá.
  return fraction === "" || hour < 23 || minute < 59;
}

/** La fracción de segundo sin ceros al final, con su punto, o vacía. */
function fractionOf(digits: string | undefined): string {
  const trimmed = (digits ?? "").replace(/0+$/, "");
  return trimmed === "" ? "" : `.${trimmed}`;
}

function formatDate(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

function formatTime(hour: number, minute: number, second: number, fraction: string): string {
  return `${pad(hour)}:${pad(minute)}:${pad(second)}${fraction}`;
}

function toDate(raw: unknown): string | null {
  if (typeof raw !== "string") throw invalid("date", raw);
  if (NON_FINITE.test(raw)) return null;
  const match = DATE_TEXT.exec(raw);
  if (!match) throw invalid("date", raw);
  const [, year, month, day, beforeCommonEra] = match;
  if (beforeCommonEra !== undefined) return null;
  const parts = [Number(year), Number(month), Number(day)] as const;
  return isCalendarDate(...parts) ? formatDate(...parts) : null;
}

/** Segundos de diferencia con UTC que dice un texto como `+02`, `-0430` o `Z`. */
function offsetSeconds(zone: string): number | null {
  if (zone === "Z" || zone === "z" || zone === "UTC") return 0;
  const digits = zone.slice(1).replace(/:/g, "");
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4) || "0");
  const seconds = Number(digits.slice(4, 6) || "0");
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const total = hours * 3600 + minutes * 60 + seconds;
  return zone.startsWith("-") ? -total : total;
}

/** Un instante en UTC, armado desde un `Date` y la fracción que traía el texto. */
function formatInstant(instant: Date, fraction: string): string | null {
  const year = instant.getUTCFullYear();
  if (Number.isNaN(year) || year < 1 || year > 9999) return null;
  const date = formatDate(year, instant.getUTCMonth() + 1, instant.getUTCDate());
  const time = formatTime(
    instant.getUTCHours(),
    instant.getUTCMinutes(),
    instant.getUTCSeconds(),
    fraction,
  );
  return `${date}T${time}Z`;
}

function toDatetime(raw: unknown): string | null {
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return formatInstant(raw, fractionOf(pad(raw.getUTCMilliseconds(), 3)));
  }
  if (typeof raw !== "string") throw invalid("datetime", raw);
  if (NON_FINITE.test(raw)) return null;
  const match = DATETIME_TEXT.exec(raw);
  if (!match) throw invalid("datetime", raw);
  const [, y, mo, d, h, mi, s, fractionDigits, zone, beforeCommonEra] = match;
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s ?? "0");
  const fraction = fractionOf(fractionDigits);
  // La hora se mira primero, antes que la fecha y que el año: una hora que no existe es un error
  // aunque lo demás tampoco quepa, como en Postgres.
  if (!isWrittenClockTime(hour, minute, second, fraction)) throw invalid("datetime", raw);
  // Año astronómico (el 1 a. C. es el año 0): el calendario y la aritmética lo usan tal cual. Hay
  // dos formas de escribir un año anterior al 0001. Con `BC`, como Postgres, el año escrito empieza
  // en 1: no existe el año 0 a. C. Sin `BC`, como ISO 8601, el 0000 ya es el año astronómico 0.
  const writtenYear = Number(y);
  if (beforeCommonEra !== undefined && writtenYear < 1) return null;
  const year = beforeCommonEra !== undefined ? 1 - writtenYear : writtenYear;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  // `24:00:00` y el segundo 60 no son una hora de reloj: `Date` los pasa solo al comienzo del día
  // o del minuto siguiente, que es el mismo instante.
  const rolls = hour === 24 || second === 60;
  if (zone === undefined) {
    if (!rolls) {
      // Una hora de reloj sin zona no se mueve: si su año no cabe, no hay a dónde llevarla.
      if (year < 1 || year > 9999) return null;
      return `${formatDate(year, month, day)}T${formatTime(hour, minute, second, fraction)}`;
    }
    // El año se mira después de pasar al día o al minuto siguiente: el fin del último día del año
    // 0 es el comienzo del 0001, y el del 9999 cae en el año 10000, que no cabe y llega nulo.
    const local = new Date(0);
    local.setUTCFullYear(year, month - 1, day);
    local.setUTCHours(hour, minute, second, 0);
    return formatInstant(local, fraction)?.slice(0, -1) ?? null;
  }
  const offset = offsetSeconds(zone);
  if (offset === null) throw invalid("datetime", raw);
  // Con zona es un instante: el año escrito puede caer fuera de 0001 a 9999 y el instante, ya en
  // UTC, dentro (o al revés). `setUTCFullYear` evita que un año menor a 100 se lea como del siglo
  // veinte; un año que `Date` no representa da una fecha inválida y `formatInstant` la rechaza.
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, 0);
  return formatInstant(new Date(instant.getTime() - offset * 1000), fraction);
}

function toTime(raw: unknown): string | null {
  if (typeof raw !== "string") throw invalid("time", raw);
  const match = TIME_TEXT.exec(raw);
  if (!match) throw invalid("time", raw);
  const [, h, mi, s, fractionDigits] = match;
  const fraction = fractionOf(fractionDigits);
  let hour = Number(h);
  let minute = Number(mi);
  let second = Number(s ?? "0");
  if (!isWrittenClockTime(hour, minute, second, fraction)) throw invalid("time", raw);
  // Como Postgres, el segundo 60 pasa al minuto siguiente, con su fracción: `23:59:60` es el fin
  // del día.
  if (second === 60) {
    second = 0;
    minute += 1;
    if (minute === 60) {
      minute = 0;
      hour += 1;
    }
  }
  return formatTime(hour, minute, second, fraction);
}

// ── JSON y binario ─────────────────────────────────────────────────────────────────────

const MAX_JSON_DEPTH = 64;

function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth > MAX_JSON_DEPTH) return false;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Object.values(value).every((item) => isJsonValue(item, depth + 1));
}

/**
 * Deja el valor como lo guardaría JSON: una copia llana, sin nada que JSON no tenga. Un valor
 * anidado más allá del tope es dato de la fuente, no una falla del conector: llega como nulo.
 */
function toJson(raw: unknown): JsonValue | null {
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch (error) {
    // Tan anidado que ni siquiera se puede recorrer.
    if (error instanceof RangeError) return null;
    throw invalid("json", raw);
  }
  // `JSON.stringify` de una función o de `undefined` no lanza: devuelve undefined.
  if (text === undefined) throw invalid("json", raw);
  const value: unknown = JSON.parse(text);
  // Lo que salió de `JSON.parse` solo puede fallar aquí por pasarse del tope de niveles.
  return isJsonValue(value) ? value : null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return btoa(binary);
}

function toBinary(raw: unknown): string {
  if (raw instanceof Uint8Array) return toBase64(raw);
  if (typeof raw === "string" && BASE64_TEXT.test(raw)) return raw;
  throw invalid("binary", raw);
}

// ── La conversión ──────────────────────────────────────────────────────────────────────

/**
 * Convierte lo que entrega la librería de una fuente a la forma única de su tipo común.
 *
 * Qué acepta cada tipo:
 * - `text`: solo texto. Lo demás lo pasa a texto el conector, que sabe cómo.
 * - `integer`: número entero exacto, `bigint` o texto de dígitos.
 * - `decimal`: texto en notación corriente o científica, `bigint` o número.
 * - `float`: número, `bigint` o texto numérico.
 * - `boolean`: solo `true` o `false`.
 * - `date`: texto `AAAA-MM-DD`. No acepta `Date`: no dice en qué zona cae el día.
 * - `datetime`: texto con fecha y hora, con o sin zona, o un `Date` (que es un instante). Un
 *   `24:00:00` llega como el comienzo del día siguiente y el segundo 60 pasa al minuto siguiente,
 *   con su fracción: es el mismo instante.
 * - `time`: texto `HH:mm[:ss[.fracción]]`. Acepta `24:00:00`, el fin del día, y el segundo 60 pasa
 *   al minuto siguiente con su fracción (`23:59:60` queda `24:00:00` y `12:00:60.5`,
 *   `12:01:00.5`), como Postgres.
 * - En los dos, la hora escrita no pasa de `24:00:00`: `24:00:00.5`, `23:59:60.5`, `25:00:00` o
 *   `10:61:00` lanzan el error interno, como lo que no corresponde al tipo. No llegan nulos.
 * - `json`: cualquier valor que JSON pueda guardar. Un texto es un texto: no se interpreta.
 * - `binary`: bytes (`Uint8Array`) o texto que ya viene en base64.
 */
export function toCommonValue<T extends CommonType>(type: T, raw: unknown): CommonValue<T>;
export function toCommonValue(type: CommonType, raw: unknown): CommonValue {
  if (raw === null || raw === undefined) return null;
  switch (type) {
    case "text":
      if (typeof raw !== "string") throw invalid(type, raw);
      return raw;
    case "integer":
      return toInteger(raw);
    case "decimal":
      return toDecimal(raw);
    case "float":
      return toFloat(raw);
    case "boolean":
      if (typeof raw !== "boolean") throw invalid(type, raw);
      return raw;
    case "date":
      return toDate(raw);
    case "datetime":
      return toDatetime(raw);
    case "time":
      return toTime(raw);
    case "json":
      return toJson(raw);
    case "binary":
      return toBinary(raw);
  }
}

function matchesCalendar(match: RegExpExecArray | null): boolean {
  if (!match) return false;
  return isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** No lleva ceros al final: la fracción se escribe de una sola forma. */
function isTrimmedFraction(digits: string | undefined): boolean {
  return digits === undefined || !digits.endsWith("0");
}

/** Dice si un valor ya tiene la forma única de su tipo. No convierte nada. */
export function isCommonValue<T extends CommonType>(
  type: T,
  value: unknown,
): value is CommonValue<T> {
  if (value === null) return true;
  switch (type) {
    case "text":
      return typeof value === "string";
    case "integer":
      if (typeof value === "number") return Number.isSafeInteger(value) && !Object.is(value, -0);
      if (typeof value !== "string" || !CANONICAL_BIG_INTEGER.test(value)) return false;
      if (value.replace("-", "").length > MAX_NUMBER_DIGITS) return false;
      // Como texto solo viaja lo que no cabe exacto en un número.
      return typeof integerFromBigInt(BigInt(value)) === "string";
    case "decimal":
      return (
        typeof value === "string" &&
        CANONICAL_DECIMAL.test(value) &&
        value.replace(/[-.]/g, "").length <= MAX_NUMBER_DIGITS &&
        (!value.startsWith("-") || /[1-9]/.test(value))
      );
    case "float":
      return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return typeof value === "string" && matchesCalendar(CANONICAL_DATE.exec(value));
    case "datetime": {
      if (typeof value !== "string") return false;
      const match = CANONICAL_DATETIME.exec(value);
      return (
        matchesCalendar(match) &&
        isClockTime(Number(match?.[4]), Number(match?.[5]), Number(match?.[6])) &&
        isTrimmedFraction(match?.[7])
      );
    }
    case "time": {
      if (typeof value !== "string") return false;
      if (value === "24:00:00") return true;
      const match = CANONICAL_TIME.exec(value);
      return (
        match !== null &&
        isClockTime(Number(match[1]), Number(match[2]), Number(match[3])) &&
        isTrimmedFraction(match[4])
      );
    }
    case "json":
      return isJsonValue(value);
    case "binary":
      return typeof value === "string" && BASE64_TEXT.test(value);
    default:
      return false;
  }
}

/**
 * Arma la función que convierte una fila cruda de la fuente a una fila de tipos comunes, según
 * las columnas del resultado. Es la forma corta de cumplir el contrato desde un conector.
 */
export function createRowEncoder(columns: readonly ColumnInfo[]): (raw: readonly unknown[]) => Row {
  const types = columns.map((column) => column.type);
  return (raw) => {
    if (raw.length !== types.length) {
      throw new AppError(
        "internal",
        `A connector produced a row with ${raw.length} values for ${types.length} columns`,
        { details: { reason: "invalid_row" } },
      );
    }
    return types.map((type, index) => toCommonValue(type, raw[index]));
  };
}

// ── Para los conectores ────────────────────────────────────────────────────────────────

/**
 * Un número de 4 bytes (`FLOAT` en MySQL, `real` en SQL Server) llega ensanchado a 8: 1.1 sería
 * 1.100000023841858. Se entrega el número de menos cifras que vuelve a ser el mismo de 4 bytes.
 */
export function shortestFloat32(value: number): number {
  for (let digits = 1; digits <= 9; digits += 1) {
    const candidate = Number(value.toPrecision(digits));
    if (Math.fround(candidate) === value) return candidate;
  }
  return value;
}

// ── Para quien lee los valores ─────────────────────────────────────────────────────────

/** Un `integer` exacto, venga como número o como texto. */
export function integerToBigInt(value: number | string): bigint {
  return BigInt(value);
}

/** Un `integer` como número. Si no cabe exacto, sale el más cercano: sirve para dibujar. */
export function integerToNumber(value: number | string): number {
  return Number(value);
}

/** Un `decimal` como número. Puede perder dígitos: sirve para dibujar, no para sumar plata. */
export function decimalToNumber(value: string): number {
  return Number(value);
}

/** Dice si un `datetime` es un instante (en UTC) o una hora de reloj sin zona. */
export function isInstant(datetime: string): boolean {
  return datetime.endsWith("Z");
}
