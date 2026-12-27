/**
 * De texto a valores con tipo: los nombres de las columnas, qué tipo tiene cada una y cómo se
 * lee cada valor.
 *
 * Los tipos se infieren mirando todos los valores de la columna, no una muestra: así uno que
 * aparece en la fila un millón no rompe la carga después. Quedan fuera a propósito `float`,
 * `json` y `binary`: un texto que parece número se guarda exacto (`decimal`), y el resto lo
 * elige una persona.
 *
 * Qué se infiere, en este orden y solo si todos los valores de la columna lo cumplen:
 * - `boolean`: `true` o `false`, sin mirar mayúsculas.
 * - `integer`: hasta 18 dígitos, sin ceros a la izquierda (un código como `007` es texto).
 * - `decimal`: con punto o coma decimal, sin ceros a la izquierda en la parte entera.
 * - `date`: `AAAA-MM-DD`, y también `31/12/2026` o `12/31/2026` (con `/`, `-` o `.`) si el orden
 *   se sabe.
 * - `datetime`: `AAAA-MM-DD HH:mm[:ss[.fracción]]` con `T` o espacio, con zona (instante) o sin
 *   ella (mezclar las dos formas en una columna la deja como texto), y las fechas de arriba con su
 *   hora.
 * - `time`: `HH:mm[:ss[.fracción]]`.
 * - `text`: todo lo demás, y una columna que no trae ningún valor.
 *
 * **La marca decimal y el orden de las fechas no se suponen** (ADR 0224). En automático salen de
 * los valores: los de la columna y, si ella sola no alcanza, los del resto del archivo, que escribe
 * todo igual. Si nada lo dice (`1.234` puede ser mil doscientos treinta y cuatro; `03/04/2026`,
 * marzo o abril), la columna queda como texto.
 *
 * Un valor vacío (sin comillas, o el texto que se eligió como vacío) es nulo en cualquier tipo.
 * Entre comillas y vacío es un texto vacío en `text` y `binary`, y nulo en los demás.
 */
import {
  type ColumnInfo,
  type CommonType,
  type CommonValue,
  type Row,
  SourceError,
  toCommonValue,
} from "@mixto/connectors";
import { type Cell, MAX_CELL_CHARS, MAX_ROW_CHARS } from "./limits";

/** Lo más largo que puede ser el nombre de una columna en el almacén, en bytes UTF-8. */
const MAX_NAME_BYTES = 63;

// ── Nombres ────────────────────────────────────────────────────────────────────────────

// Caracteres de control y separadores de línea: no se ven y no se pueden escribir en una consulta.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/gu;

/** Corta un texto a lo más `max` bytes sin partir un carácter. */
function clipBytes(text: string, max: number): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  let out = "";
  let size = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(char, "utf8");
    if (size + bytes > max) break;
    out += char;
    size += bytes;
  }
  return out;
}

/**
 * Los nombres de las columnas de una fila de encabezado. Se limpian para que sirvan en el
 * almacén: sin caracteres de control, sin espacios en los bordes, a lo más 63 bytes, y los
 * vacíos y los repetidos reciben un nombre propio (`column_3`, `ventas_2`).
 */
export function columnNames(header: readonly Cell[], width: number): string[] {
  const used = new Set<string>();
  const names: string[] = [];
  for (let index = 0; index < width; index += 1) {
    let name = clipBytes((header[index] ?? "").replace(CONTROL, " ").trim(), MAX_NAME_BYTES);
    if (name === "") name = `column_${index + 1}`;
    if (used.has(name)) {
      for (let n = 2; ; n += 1) {
        const suffix = `_${n}`;
        const candidate = `${clipBytes(name, MAX_NAME_BYTES - suffix.length)}${suffix}`;
        if (!used.has(candidate)) {
          name = candidate;
          break;
        }
      }
    }
    used.add(name);
    names.push(name);
  }
  return names;
}

// ── Cómo se escriben los números y las fechas ──────────────────────────────────────────

export type DecimalMark = "point" | "comma";
export type DayOrder = "dmy" | "mdy";

export interface CellOptions {
  /**
   * La marca decimal. `canonical` es como escribe un programa: punto y sin separador de miles.
   * `plain` es lo mismo elegido por una persona (o conservado de una carga antigua), y el error lo
   * dice. Con `point` o `comma` la otra marca separa miles. Con `auto` la dicen los valores.
   */
  readonly decimalSeparator: "canonical" | "plain" | "auto" | DecimalMark;
  /** El orden de una fecha como `31/12/2026`. Sin él (o con `iso`) solo se leen `AAAA-MM-DD`. */
  readonly dateOrder?: "iso" | "auto" | DayOrder;
  /** Un valor escrito exactamente así se lee como vacío. */
  readonly nullText: string | null;
}

/** Cómo se lee una columna. `null`: el archivo no lo dice, y no se adivina. */
export interface ColumnReading {
  readonly mark: "canonical" | DecimalMark | null;
  readonly order: "iso" | DayOrder | null;
}

/** Qué marcas y qué órdenes mostró sin duda alguna columna del archivo. */
export interface Evidence {
  readonly point: boolean;
  readonly comma: boolean;
  readonly dmy: boolean;
  readonly mdy: boolean;
}

/** Lo que dice el archivo cuando las columnas solas no alcanzan: nada, si se contradicen. */
function only<T>(first: T, hasFirst: boolean, second: T, hasSecond: boolean): T | null {
  if (hasFirst === hasSecond) return null;
  return hasFirst ? first : second;
}

/** Un número con separador de miles: grupos de tres, sin cero adelante. */
const GROUPED: Record<DecimalMark, RegExp> = {
  point: /^-?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/,
  comma: /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/,
};
const SEPARATOR = /[.,]/;

/** Un número como lo entiende `toCommonValue`, o `null` si no se escribe como número. */
function numberText(text: string, mark: ColumnReading["mark"]): string | null {
  if (mark === "canonical") return text;
  if (mark === null) return SEPARATOR.test(text) ? null : text;
  const thousands = mark === "point" ? "," : ".";
  let plain = text;
  if (plain.includes(thousands)) {
    if (!GROUPED[mark].test(plain)) return null;
    plain = plain.replaceAll(thousands, "");
  }
  return mark === "comma" ? plain.replace(",", ".") : plain;
}

/** Día, mes y año (o mes, día y año), con o sin hora de reloj. */
const WRITTEN_DATE =
  /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[ T](\d{1,2})(:\d{2}(?::\d{2}(?:\.\d{1,9})?)?))?$/;

/** La fecha escrita como `AAAA-MM-DD`, con su hora; `null` si el texto no tiene esa forma. */
function isoOf(text: string, order: DayOrder): string | null {
  const match = WRITTEN_DATE.exec(text);
  if (match === null) return null;
  const [, first = "", , second = "", year = "", hour, rest = ""] = match;
  const [day, month] = order === "dmy" ? [first, second] : [second, first];
  const date = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return hour === undefined ? date : `${date}T${hour.padStart(2, "0")}${rest}`;
}

/** El texto de una fecha como lo entiende `toCommonValue`; lo que no se sabe leer queda igual. */
function dateText(text: string, order: ColumnReading["order"]): string {
  if (order === "iso") return text;
  if (order !== null) return isoOf(text, order) ?? text;
  // Sin saber el orden solo vale lo que se lee igual de las dos formas (`05/05/2026`).
  const dmy = isoOf(text, "dmy");
  return dmy !== null && dmy === isoOf(text, "mdy") ? dmy : text;
}

// ── Tipos ──────────────────────────────────────────────────────────────────────────────

const BOOLEAN = /^(?:true|false)$/i;
const INTEGER = /^-?(?:0|[1-9]\d{0,17})$/;
const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:(Z|z)|[+-]\d{2}(?::?\d{2})?)?$/;
const TIME = /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/;

const MAYBE_BOOLEAN = 1;
const MAYBE_INTEGER = 2;
const MAYBE_DECIMAL = 4;
const MAYBE_DATE = 8;
const MAYBE_DATETIME = 16;
const MAYBE_TIME = 32;

/** Hasta este largo y sin exponente, un número bien escrito siempre cabe como decimal. */
const SURELY_DECIMAL_CHARS = 100;

/** Dice si `toCommonValue` acepta el texto como ese tipo y no pierde el valor. */
function fits(type: "decimal" | "date" | "datetime" | "time", text: string): boolean {
  try {
    return toCommonValue(type, text) !== null;
  } catch {
    return false;
  }
}

/** Lo que todavía puede ser una columna, con cada marca y cada orden posibles. */
interface Seen {
  plain: number;
  /** Los bits de número con cada marca de `marks`. */
  readonly numbers: number[];
  /** Los bits de fecha con cada orden de `orders`. */
  readonly dates: number[];
  seen: boolean;
  zoned: boolean;
  clock: boolean;
  /** Algún valor trae punto o coma: la marca cambia lo que se lee. */
  separated: boolean;
  /** Con cada marca de `marks`, si algún valor mostró esa marca haciendo de decimal. */
  readonly fraction: boolean[];
  /** Alguna fecha se lee distinto según el orden. */
  mixed: boolean;
}

/**
 * Va viendo los valores de cada columna y al final dice de qué tipo es y cómo se lee. Guarda solo
 * qué sigue siendo posible: no recuerda los valores.
 */
export function createTypeInferrer(width: number, options: CellOptions) {
  const marks: readonly ("canonical" | DecimalMark)[] =
    options.decimalSeparator === "auto" ? ["point", "comma"] : [markOf(options.decimalSeparator)];
  const orders: readonly ("iso" | DayOrder)[] =
    options.dateOrder === "auto" ? ["dmy", "mdy"] : [options.dateOrder ?? "iso"];
  const columns: Seen[] = Array.from({ length: width }, () => ({
    plain: MAYBE_BOOLEAN | MAYBE_TIME,
    numbers: marks.map(() => MAYBE_INTEGER | MAYBE_DECIMAL),
    dates: orders.map(() => MAYBE_DATE | MAYBE_DATETIME),
    seen: false,
    zoned: false,
    clock: false,
    separated: false,
    fraction: marks.map(() => false),
    mixed: false,
  }));

  function numberBits(still: number, cell: string, mark: "canonical" | DecimalMark): number {
    const number = numberText(cell, mark);
    if (number === null) return 0;
    let bits = still;
    if (bits & MAYBE_INTEGER && !INTEGER.test(number)) bits &= ~MAYBE_INTEGER;
    if (bits & MAYBE_DECIMAL) {
      if (!DECIMAL.test(number)) {
        bits &= ~MAYBE_DECIMAL;
      } else if (
        (number.length > SURELY_DECIMAL_CHARS || /[eE]/.test(number)) &&
        !fits("decimal", number)
      ) {
        // Bien escrito, pero con más cifras de las que un decimal guarda (o un exponente que las
        // daría): como decimal no se podría leer, y la carga fallaría después.
        bits &= ~MAYBE_DECIMAL;
      }
    }
    return bits;
  }

  function dateBits(column: Seen, still: number, cell: string, order: "iso" | DayOrder): number {
    const text = dateText(cell, order);
    let bits = still;
    if (bits & MAYBE_DATE && !(DATE.test(text) && fits("date", text))) bits &= ~MAYBE_DATE;
    if (bits & MAYBE_DATETIME) {
      if (!DATETIME.test(text) || !fits("datetime", text)) {
        bits &= ~MAYBE_DATETIME;
      } else if (/[Zz]|[+-]\d{2}(?::?\d{2})?$/.test(text.slice(10))) {
        column.zoned = true;
      } else {
        column.clock = true;
      }
    }
    return bits;
  }

  function observeCell(column: Seen, cell: string): void {
    column.seen = true;
    if (column.plain & MAYBE_BOOLEAN && !BOOLEAN.test(cell)) column.plain &= ~MAYBE_BOOLEAN;
    if (column.plain & MAYBE_TIME && !(TIME.test(cell) && fits("time", cell))) {
      column.plain &= ~MAYBE_TIME;
    }
    column.separated ||= SEPARATOR.test(cell);
    marks.forEach((mark, i) => {
      const still = column.numbers[i] ?? 0;
      if (still === 0) return;
      column.numbers[i] = numberBits(still, cell, mark);
      // `numberText` deja la marca decimal como punto, y quita la de miles.
      column.fraction[i] ||= numberText(cell, mark)?.includes(".") === true;
    });
    orders.forEach((order, i) => {
      const still = column.dates[i] ?? 0;
      if (still !== 0) column.dates[i] = dateBits(column, still, cell, order);
    });
    if (orders.length > 1 && !column.mixed) {
      column.mixed = isoOf(cell, "dmy") !== isoOf(cell, "mdy");
    }
  }

  /** La columna solo se lee con la primera de dos opciones (`true`) o solo con la segunda. */
  const onlyWith = (bits: readonly number[], index: number): boolean =>
    bits.length > 1 && bits[index] !== 0 && bits[1 - index] === 0;

  /**
   * Para las otras columnas solo cuenta una marca vista haciendo de decimal (`12,5`). Agrupar de a
   * tres no dice nada de ellas: así se escriben también cuentas y direcciones (`1.101.001`,
   * `192.168.100.200`), y por una de esas un `1.125` se leería mil ciento veinticinco.
   */
  function evidence(): Evidence {
    const said = (mark: 0 | 1) => (c: Seen) =>
      c.fraction[mark] === true && onlyWith(c.numbers, mark);
    return {
      point: columns.some(said(0)),
      comma: columns.some(said(1)),
      dmy: columns.some((c) => onlyWith(c.dates, 0)),
      mdy: columns.some((c) => onlyWith(c.dates, 1)),
    };
  }

  /** El tipo de una columna y con qué se lee, sabiendo lo que dice el resto del archivo. */
  function read(column: Seen, file: Evidence): { type: CommonType; reading: ColumnReading } {
    /** Cuál de las opciones vale: la única que sirve, o la que dice el archivo. */
    function choose(bits: readonly number[], ambiguous: boolean, said: number | null) {
      if (bits.length === 1) return 0;
      const viable = [0, 1].filter((i) => bits[i] !== 0);
      if (viable.length === 1) return viable[0] ?? null;
      // Sirven las dos y se leen igual: da lo mismo cuál.
      if (viable.length === 2 && !ambiguous) return 0;
      return said;
    }
    const mark = choose(column.numbers, column.separated, only(0, file.point, 1, file.comma));
    const order = choose(column.dates, column.mixed, only(0, file.dmy, 1, file.mdy));
    const still =
      column.plain |
      (mark === null ? 0 : (column.numbers[mark] ?? 0)) |
      (order === null ? 0 : (column.dates[order] ?? 0));
    const type = ((): CommonType => {
      if (!column.seen) return "text";
      if (still & MAYBE_BOOLEAN) return "boolean";
      if (still & MAYBE_INTEGER) return "integer";
      if (still & MAYBE_DECIMAL) return "decimal";
      if (still & MAYBE_DATE) return "date";
      // Una columna con instantes y con horas de reloj a la vez no es de un solo tipo.
      if (still & MAYBE_DATETIME && !(column.zoned && column.clock)) return "datetime";
      if (still & MAYBE_TIME) return "time";
      return "text";
    })();
    return {
      type,
      reading: {
        mark: mark === null ? null : (marks[mark] ?? null),
        order: order === null ? null : (orders[order] ?? null),
      },
    };
  }

  return {
    /** Mira una fila de datos. */
    observe(row: readonly Cell[]): void {
      columns.forEach((column, index) => {
        const cell = row[index];
        if (cell === undefined || cell === null || cell === "" || cell === options.nullText) return;
        observeCell(column, cell);
      });
    },

    evidence,

    /**
     * El tipo de cada columna y cómo se lee, con lo visto hasta ahora. `file`: lo que dice el
     * archivo entero, si las columnas se miran en más de un lector.
     */
    resolve(file: Evidence = evidence()) {
      const all = columns.map((column) => read(column, file));
      return { types: all.map((c) => c.type), readings: all.map((c) => c.reading) };
    },
  };
}

// ── Valores ────────────────────────────────────────────────────────────────────────────

/** Lo que `toCommonValue` devuelve como nulo porque el valor no es finito, no porque falle. */
const NON_FINITE = /^[+-]?(?:nan|inf|infinity)$/i;
const SAFE_INTEGER = /^-?(?:0|[1-9]\d{0,14})$/;
const BOOLEAN_WORDS = new Map<string, boolean>([
  ["true", true],
  ["false", false],
  ["1", true],
  ["0", false],
  ["yes", true],
  ["no", false],
]);

function unreadable(): SourceError {
  return new SourceError("configuration", "A value does not fit the type chosen for its column");
}

function convert(type: CommonType, cell: string, reading: ColumnReading): CommonValue {
  switch (type) {
    case "text":
      return cell;
    case "integer": {
      if (SAFE_INTEGER.test(cell)) return Number(cell) + 0;
      const text = numberText(cell, reading.mark);
      return text === null ? fail() : toCommonValue("integer", text);
    }
    case "decimal":
    case "float": {
      const text = numberText(cell, reading.mark);
      return text === null ? fail() : toCommonValue(type, text);
    }
    case "boolean": {
      const value = BOOLEAN_WORDS.get(cell.toLowerCase());
      return value === undefined ? fail() : value;
    }
    case "json":
      return toCommonValue("json", JSON.parse(cell));
    case "date":
    case "datetime":
      return toCommonValue(type, dateText(cell, reading.order));
    default:
      return toCommonValue(type, cell);
  }
}

function fail(): never {
  throw unreadable();
}

// ── Cuánto pesa un valor ya convertido ─────────────────────────────────────────────────

/** Lo más que ocupa un número escrito (`-1.7976931348623157e+308`). */
export const NUMBER_CHARS = 24;
/** Lo que ocupa un booleano escrito (`false`). */
export const BOOLEAN_CHARS = 5;

/**
 * Cuánto pesa un valor ya convertido, en caracteres: lo que ocupa como viaja. Un texto, un
 * decimal, una fecha o un entero grande pesan su largo; un número y un booleano, un peso fijo; y
 * un JSON, el largo de su texto. Es lo que decide cuándo se corta un lote, no el texto crudo del
 * archivo: una conversión puede dar un valor mucho más largo que la celda (un `1e999` decimal son
 * mil dígitos).
 */
export function valueChars(value: CommonValue): number {
  if (value === null) return 0;
  switch (typeof value) {
    case "string":
      return value.length;
    case "number":
      return NUMBER_CHARS;
    case "boolean":
      return BOOLEAN_CHARS;
    default:
      return JSON.stringify(value).length;
  }
}

/** Una fila ya convertida y lo que pesa, en caracteres. */
export interface ConvertedRow {
  readonly values: Row;
  readonly chars: number;
}

/** Con qué se lee un número cuando la marca está elegida. */
function markOf(chosen: "canonical" | "plain" | DecimalMark): "canonical" | DecimalMark {
  return chosen === "plain" ? "canonical" : chosen;
}

/** Con qué se lee una columna cuando solo se sabe lo que se eligió. */
function chosenReading(options: CellOptions): ColumnReading {
  const { decimalSeparator, dateOrder = "iso" } = options;
  return {
    mark: decimalSeparator === "auto" ? null : markOf(decimalSeparator),
    order: dateOrder === "auto" ? null : dateOrder,
  };
}

/** Qué le falta saber al archivo, si por eso no se pudo leer el valor. Nunca lleva el valor. */
function missingHint(
  type: CommonType,
  cell: string,
  reading: ColumnReading,
  options: CellOptions,
): string {
  const numeric = ["integer", "decimal", "float"].includes(type);
  const dated = type === "date" || type === "datetime";
  if (options.decimalSeparator === "plain" && numeric && cell.includes(",")) {
    return ": numbers are read with a point and no thousands separator, choose the decimal mark";
  }
  if (options.dateOrder === "iso" && dated && WRITTEN_DATE.test(cell)) {
    return ": only year-month-day dates are read, choose the date order";
  }
  if (reading.mark === null && numeric) {
    return SEPARATOR.test(cell)
      ? ": the file does not say if the point or the comma marks decimals, choose it"
      : "";
  }
  if (reading.order === null && dated) {
    return WRITTEN_DATE.test(cell)
      ? ": the file does not say if dates start with the day or the month, choose it"
      : "";
  }
  return "";
}

/**
 * Convierte filas de texto a filas de valores, con un tipo por columna, y dice cuánto pesa cada
 * fila ya convertida. Un valor que no cabe en el tipo de su columna es un error de
 * `configuration`: se arregla eligiendo otro tipo. El mismo error sale si el valor convertido
 * pesa más que `MAX_CELL_CHARS`: ninguna conversión da un valor sin tope. Y una fila que ya
 * convertida pesa más que `MAX_ROW_CHARS` tampoco se lee: el lector acota la fila como viene en
 * el archivo, pero una conversión puede hacerla crecer. El mensaje del error nombra la fila y la
 * columna, nunca el valor.
 */
export function createRowConverter(
  columns: readonly ColumnInfo[],
  options: CellOptions,
  /** Cómo se lee cada columna, si se averiguó mirando el archivo. */
  readings?: readonly ColumnReading[],
): (row: readonly Cell[], rowNumber: number) => ConvertedRow {
  const width = columns.length;
  const chosen = chosenReading(options);
  const types = columns.map((column) => column.type);
  return (row, rowNumber) => {
    if (row.length > width) {
      for (let index = width; index < row.length; index += 1) {
        const extra = row[index];
        if (extra !== null && extra !== undefined && extra !== "") {
          throw new SourceError("configuration", "A row has more values than the first row", {
            sourceMessage: `row ${rowNumber} has ${row.length} values, and the first row has ${width}`,
          });
        }
      }
    }
    const values: CommonValue[] = new Array<CommonValue>(width);
    let chars = 0;
    for (let index = 0; index < width; index += 1) {
      const type = types[index] ?? "text";
      const cell = row[index] ?? null;
      if (cell === null || (options.nullText !== null && cell === options.nullText)) {
        values[index] = null;
        continue;
      }
      if (cell === "") {
        values[index] = type === "text" || type === "binary" ? "" : null;
        continue;
      }
      const reading = readings?.[index] ?? chosen;
      try {
        const value = convert(type, cell, reading);
        // Un valor que existe y sale nulo se perdería: solo `NaN` e infinitos son nulos de verdad.
        if (value === null && !NON_FINITE.test(cell)) throw unreadable();
        const weight = valueChars(value);
        if (weight > MAX_CELL_CHARS) throw unreadable();
        chars += weight;
        values[index] = value;
      } catch {
        // Lo que lance la conversión puede traer el valor: el error de aquí no lo lleva.
        throw new SourceError("configuration", unreadable().message, {
          sourceMessage: `row ${rowNumber}, column "${columns[index]?.name ?? index + 1}" cannot be read as ${type}${missingHint(type, cell, reading, options)}`,
        });
      }
      // Se mira valor a valor: no hace falta convertir la fila entera para saber que no cabe.
      if (chars > MAX_ROW_CHARS) {
        throw new SourceError("configuration", "A row is longer than allowed", {
          sourceMessage: `row ${rowNumber} is longer than ${MAX_ROW_CHARS} characters once its values are read`,
        });
      }
    }
    return { values, chars };
  };
}
