/**
 * De los objetos de un JSON a una tabla: qué columnas hay, de qué tipo es cada una y qué texto
 * lleva cada celda, para que de ahí en adelante la conversión sea la misma que la de un CSV
 * (`cells.ts`).
 *
 * La regla del aplanado (ADR 0221):
 * - Cada propiedad de una fila es una columna. Las columnas salen de **todas** las filas, en el
 *   orden en que aparecen: una propiedad que falta en una fila queda vacía en ella.
 * - Un objeto dentro de otro se abre en columnas `padre.hijo`, hasta `depth` niveles.
 * - Una lista no se abre en filas: queda entera en una columna JSON. Igual un objeto más hondo que
 *   `depth`, y un objeto o una lista vacíos.
 * - Un campo que en unas filas es un objeto y en otras viene nulo o vacío no suma una columna
 *   aparte. Si en unas es un objeto y en otras un valor suelto, quedan las dos columnas.
 *
 * El tipo respeta lo que el JSON dice: un número es un número, `true` y `false` son booleanos y un
 * texto es un texto, aunque parezca número (`"007"`, `"10"`). Dos cosas se escriben como texto
 * porque JSON no tiene cómo decirlas, y se toman por lo que son:
 * - Las fechas, fechas y horas y horas, con las mismas formas que en un CSV.
 * - Los decimales que se escriben entre comillas para no perder cifras (`"125.90"`): una columna de
 *   textos que son todos números con la marca decimal del archivo (punto, o coma) es decimal. No se
 *   supone moneda, país ni idioma, y ningún nombre de propiedad cambia cómo se lee su valor.
 * Si una columna mezcla clases, es texto; si trae listas u objetos, es JSON.
 */
import { type ColumnInfo, type CommonType, SourceError } from "@mixto/connectors";
import {
  type CellOptions,
  type ColumnReading,
  columnNames,
  createTypeInferrer,
  type Evidence,
} from "./cells";
import { type JsonNode, JsonNumber, type JsonObject } from "./json";
import { type Cell, MAX_ROW_CELLS } from "./limits";

export interface JsonTableOptions {
  readonly depth: number;
  /**
   * La marca decimal y el orden de las fechas de lo escrito entre comillas. Los números sin
   * comillas son de JSON y siempre traen punto. `nullText` se aplica a los textos, no a los
   * números: `0` no es `"0"`.
   */
  readonly cells: CellOptions;
}

export interface JsonTable {
  readonly columns: ColumnInfo[];
  /** Cómo se lee cada columna. */
  readonly readings: ColumnReading[];
  /** Las celdas de una fila, en el orden de `columns`, ya escritas para el tipo de cada una. */
  cellsOf(row: JsonObject): Cell[];
}

const NUMBER = 1;
const BOOLEAN = 2;
const TEXT = 4;
/** Una lista o un objeto que va entero en una celda. */
const WHOLE = 8;

/** Un número escrito con su marca decimal: ni un código (`10`, `007`) ni un exponente. */
const MARKED = {
  canonical: /^-?(?:0|[1-9]\d*)\.\d+$/,
  point: /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)\.\d+$/,
  comma: /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+),\d+$/,
} as const;
const MARKS = ["canonical", "point", "comma"] as const;

/** Los tipos cuyas celdas son el número tal como vino. */
const NUMERIC: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);
/** Un número de JSON siempre se escribe igual: con punto y sin separador de miles. */
const JSON_NUMBER: ColumnReading = { mark: "canonical", order: "iso" };

interface Column {
  readonly path: readonly string[];
  readonly node: Node;
  kinds: number;
  /** Algún valor que no es nulo ni un objeto o lista vacíos. */
  holds: boolean;
  /** Algún objeto o lista vacíos. */
  empties: boolean;
  /** Algún número que no cabe exacto en el tipo JSON, que guarda números de coma flotante. */
  inexact: boolean;
  /** Las marcas decimales con las que algún texto no es un número escrito. */
  readonly unmarked: Set<(typeof MARKS)[number]>;
  /** Los números de JSON y los textos se miran aparte: solo los textos dependen del archivo. */
  readonly numbers: ReturnType<typeof createTypeInferrer>;
  readonly texts: ReturnType<typeof createTypeInferrer>;
}

interface Node {
  readonly children: Map<string, Node>;
  /** Alguna fila trae aquí un objeto que se abrió en columnas. */
  opened: boolean;
  column: Column | null;
}

const node = (): Node => ({ children: new Map(), opened: false, column: null });

/** Los dígitos que importan de un número escrito, y su exponente. */
function digitsOf(text: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (match === null) return text;
  const [, sign = "", integer = "", fraction = "", exponent = "0"] = match;
  const all = `${integer}${fraction}`.replace(/^0+/, "");
  // A mano y no con `/0+$/`: esa expresión prueba desde cada cero y, con muchos ceros seguidos de
  // otra cifra, tarda el cuadrado del largo (15 s con 200 000, sin atender a nadie mientras).
  let end = all.length;
  while (end > 0 && all[end - 1] === "0") end -= 1;
  const significant = all.slice(0, end);
  if (significant === "") return "0";
  const scale = Number(exponent) - fraction.length + (all.length - significant.length);
  return `${sign}${significant}e${scale}`;
}

/** Si el número se puede guardar en un valor JSON sin perder cifras. */
function isExact(text: string): boolean {
  // Hasta 15 caracteres sin exponente son a lo más 15 cifras: caben siempre.
  if (text.length <= 15 && !/[eE]/.test(text)) return true;
  const value = Number(text);
  return Number.isFinite(value) && digitsOf(String(value)) === digitsOf(text);
}

function hasInexact(value: JsonNode): boolean {
  if (value instanceof JsonNumber) return !isExact(value.text);
  if (Array.isArray(value)) return value.some(hasInexact);
  if (value instanceof Map) {
    for (const child of value.values()) if (hasInexact(child)) return true;
  }
  return false;
}

/** El valor como texto JSON, con los números tal como venían y las claves en su orden. */
function jsonText(value: JsonNode): string {
  if (value instanceof JsonNumber) return value.text;
  if (Array.isArray(value)) return `[${value.map(jsonText).join(",")}]`;
  if (value instanceof Map) {
    const entries = Array.from(
      value,
      ([key, child]) => `${JSON.stringify(key)}:${jsonText(child)}`,
    );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

const isEmpty = (value: JsonNode): boolean =>
  (Array.isArray(value) && value.length === 0) || (value instanceof Map && value.size === 0);

/**
 * Va viendo todas las filas y al final dice las columnas. Guarda por columna solo qué clases de
 * valores trae: no recuerda los valores.
 */
export function createJsonColumns(options: JsonTableOptions) {
  const { depth, cells: cellOptions } = options;
  const { nullText } = cellOptions;
  const root = node();
  const columns: Column[] = [];

  function columnAt(at: Node, path: readonly string[]): Column {
    if (at.column !== null) return at.column;
    if (columns.length >= MAX_ROW_CELLS) {
      throw new SourceError("configuration", "A row has more values than allowed", {
        sourceMessage: `the rows have more than ${MAX_ROW_CELLS} columns: lower the levels to flatten, or check where the rows are`,
      });
    }
    at.column = {
      path: [...path],
      node: at,
      kinds: 0,
      holds: false,
      empties: false,
      inexact: false,
      unmarked: new Set(),
      numbers: createTypeInferrer(1, { decimalSeparator: "canonical", nullText: null }),
      texts: createTypeInferrer(1, { ...cellOptions, nullText: null }),
    };
    columns.push(at.column);
    return at.column;
  }

  function see(column: Column, value: JsonNode): void {
    if (value === null || value === nullText) return;
    if (isEmpty(value)) {
      column.empties = true;
      return;
    }
    column.holds = true;
    if (value instanceof JsonNumber) {
      column.kinds |= NUMBER;
      column.inexact ||= !isExact(value.text);
      column.numbers.observe([value.text]);
    } else if (typeof value === "boolean") {
      column.kinds |= BOOLEAN;
    } else if (typeof value === "string") {
      // Un texto vacío no dice de qué tipo es la columna, como en un CSV.
      if (value === "") return;
      column.kinds |= TEXT;
      for (const mark of MARKS) if (!MARKED[mark].test(value)) column.unmarked.add(mark);
      column.texts.observe([value]);
    } else {
      column.kinds |= WHOLE;
      column.inexact ||= hasInexact(value);
    }
  }

  /** Recorre una fila y entrega cada valor que va en una columna. */
  function walk(
    object: JsonObject,
    at: Node,
    path: string[],
    visit: (child: Node, path: readonly string[], value: JsonNode) => void,
  ): void {
    for (const [key, value] of object) {
      let child = at.children.get(key);
      if (child === undefined) {
        child = node();
        at.children.set(key, child);
      }
      path.push(key);
      if (value instanceof Map && value.size > 0 && path.length <= depth) {
        child.opened = true;
        walk(value, child, path, visit);
      } else {
        visit(child, path, value);
      }
      path.pop();
    }
  }

  /** Lo que dicen sin duda los textos de alguna columna: vale para todo el archivo. */
  function evidence(): Evidence {
    const all = columns.map((column) => {
      const found = column.texts.evidence();
      // Un texto que termina siendo texto (un código, una versión) no dice cómo se escriben los
      // números: solo cuentan las columnas cuyos textos son todos decimales con esa marca.
      return {
        ...found,
        point: found.point && !column.unmarked.has("point"),
        comma: found.comma && !column.unmarked.has("comma"),
      };
    });
    return {
      point: all.some((e) => e.point),
      comma: all.some((e) => e.comma),
      dmy: all.some((e) => e.dmy),
      mdy: all.some((e) => e.mdy),
    };
  }

  function readingOf(column: Column, file: Evidence): { type: CommonType; reading: ColumnReading } {
    const { kinds } = column;
    const given = (type: CommonType) => ({ type, reading: JSON_NUMBER });
    if (kinds & WHOLE || column.empties) return given(column.inexact ? "text" : "json");
    if (kinds === BOOLEAN) return given("boolean");
    if (kinds === NUMBER) return given(column.numbers.resolve().types[0] ?? "text");
    const { types, readings } = column.texts.resolve(file);
    const inferred = types[0] ?? "text";
    const reading = readings[0] ?? JSON_NUMBER;
    if (kinds !== TEXT) return { type: "text", reading };
    if (inferred === "date" || inferred === "datetime" || inferred === "time") {
      return { type: inferred, reading };
    }
    const written =
      inferred === "decimal" && reading.mark !== null && !column.unmarked.has(reading.mark);
    return { type: written ? "decimal" : "text", reading };
  }

  return {
    observe(row: JsonObject): void {
      walk(row, root, [], (child, path, value) => see(columnAt(child, path), value));
    },

    /** Las columnas, con los tipos que eligió una persona donde los eligió. */
    table(overrides: Readonly<Record<string, CommonType>>): JsonTable {
      // Lo que solo trae nulos o vacíos donde otras filas traen un objeto ya tiene sus columnas.
      const kept = columns.filter((column) => column.holds || !column.node.opened);
      if (kept.length === 0) {
        throw new SourceError("configuration", "The file has no rows", {
          sourceMessage: "the rows of the file have no properties",
        });
      }
      const names = columnNames(
        kept.map((column) => column.path.join(".")),
        kept.length,
      );
      const file = evidence();
      const readings: ColumnReading[] = [];
      const typed = kept.map((column, index): ColumnInfo => {
        const name = names[index] as string;
        const chosen = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
        const found = readingOf(column, file);
        // Una columna de números de JSON que se pide leer de otra forma sigue trayendo su punto.
        readings.push(column.kinds === NUMBER ? JSON_NUMBER : found.reading);
        const type = chosen ?? found.type;
        if (type === "json" && column.inexact) {
          throw new SourceError("configuration", "A value does not fit the type of its column", {
            sourceMessage: `column "${name}" has a number with more digits than JSON keeps: read it as text`,
          });
        }
        return { name, type };
      });
      const position = new Map(kept.map((column, index) => [column, index]));

      return {
        columns: typed,
        readings,
        cellsOf(row) {
          const cells = new Array<Cell>(typed.length).fill(null);
          walk(row, root, [], (child, _path, value) => {
            const column = child.column;
            const index = column === null ? undefined : position.get(column);
            if (index === undefined) {
              // Una columna que no quedó solo trae nulos o vacíos.
              if (value === null || value === nullText || isEmpty(value)) return;
              // La primera vuelta vio todas las filas: esto es un archivo que cambió.
              throw new SourceError("unavailable", "The file changed while it was being read");
            }
            if (value === null || value === nullText) return;
            const type = typed[index]?.type;
            if (type === "json") cells[index] = jsonText(value);
            else if (typeof value === "string") cells[index] = value;
            else if (value instanceof JsonNumber && type !== undefined && NUMERIC.has(type)) {
              // Junto a textos con coma decimal, el número se escribe como ellos: se leen juntos.
              cells[index] =
                readings[index]?.mark === "comma" ? value.text.replace(".", ",") : value.text;
            } else cells[index] = jsonText(value);
          });
          return cells;
        },
      };
    },
  };
}
