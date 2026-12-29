/**
 * From the objects of a JSON to a table: which columns there are, which type each one is and which
 * text each cell carries, so that from there on the conversion is the same as that of a CSV
 * (`cells.ts`).
 *
 * The flattening rule (ADR 0221):
 * - Each property of a row is a column. The columns come from **all** the rows, in the order they
 *   appear: a property missing in a row is left empty in it.
 * - An object inside another is opened into columns `parent.child`, up to `depth` levels.
 * - A list is not opened into rows: it stays whole in a JSON column. The same for an object deeper
 *   than `depth`, and an empty object or list.
 * - A field that in some rows is an object and in others comes null or empty does not add a column
 *   apart. If in some it is an object and in others a loose value, both columns remain.
 *
 * The type respects what the JSON says: a number is a number, `true` and `false` are booleans and a
 * text is a text, even if it looks like a number (`"007"`, `"10"`). Two things are written as text
 * because JSON has no way to say them, and are taken for what they are:
 * - Dates, dates and times and times, with the same shapes as in a CSV.
 * - Decimals written in quotes so as not to lose digits (`"125.90"`): a column of texts that are
 *   all numbers with the file's decimal mark (point, or comma) is decimal. No currency, country or
 *   language is assumed, and no property name changes how its value is read. If a column mixes
 *   classes, it is text; if it brings lists or objects, it is JSON.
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
   * The decimal mark and the order of dates of what is written in quotes. Unquoted numbers are
   * JSON's and always have a point. `nullText` is applied to texts, not to numbers: `0` is not
   * `"0"`.
   */
  readonly cells: CellOptions;
}

export interface JsonTable {
  readonly columns: ColumnInfo[];
  /** How each column is read. */
  readonly readings: ColumnReading[];
  /** The cells of a row, in the order of `columns`, already written for the type of each one. */
  cellsOf(row: JsonObject): Cell[];
}

const NUMBER = 1;
const BOOLEAN = 2;
const TEXT = 4;
/** A list or an object that goes whole in a cell. */
const WHOLE = 8;

/** A number written with its decimal mark: neither a code (`10`, `007`) nor an exponent. */
const MARKED = {
  canonical: /^-?(?:0|[1-9]\d*)\.\d+$/,
  point: /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)\.\d+$/,
  comma: /^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+),\d+$/,
} as const;
const MARKS = ["canonical", "point", "comma"] as const;

/** The types whose cells are the number as it came. */
const NUMERIC: ReadonlySet<CommonType> = new Set(["integer", "decimal", "float"]);
/** A JSON number is always written the same: with a point and no thousands separator. */
const JSON_NUMBER: ColumnReading = { mark: "canonical", order: "iso" };

interface Column {
  readonly path: readonly string[];
  readonly node: Node;
  kinds: number;
  /** Some value that is neither null nor an empty object or list. */
  holds: boolean;
  /** Some empty object or list. */
  empties: boolean;
  /** Some number that does not fit exactly in the JSON type, which keeps floating point numbers. */
  inexact: boolean;
  /** The decimal marks with which some text is not a written number. */
  readonly unmarked: Set<(typeof MARKS)[number]>;
  /** JSON numbers and texts are looked at apart: only texts depend on the file. */
  readonly numbers: ReturnType<typeof createTypeInferrer>;
  readonly texts: ReturnType<typeof createTypeInferrer>;
}

interface Node {
  readonly children: Map<string, Node>;
  /** Some row brings here an object that was opened into columns. */
  opened: boolean;
  column: Column | null;
}

const node = (): Node => ({ children: new Map(), opened: false, column: null });

/** The digits that matter of a written number, and its exponent. */
function digitsOf(text: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (match === null) return text;
  const [, sign = "", integer = "", fraction = "", exponent = "0"] = match;
  const all = `${integer}${fraction}`.replace(/^0+/, "");
  // By hand and not with `/0+$/`: that expression tries from each zero and, with many zeros
  // followed by another digit, takes the square of the length (15 s with 200,000, without serving
  // anyone meanwhile).
  let end = all.length;
  while (end > 0 && all[end - 1] === "0") end -= 1;
  const significant = all.slice(0, end);
  if (significant === "") return "0";
  const scale = Number(exponent) - fraction.length + (all.length - significant.length);
  return `${sign}${significant}e${scale}`;
}

/** Whether the number can be kept in a JSON value without losing digits. */
function isExact(text: string): boolean {
  // Up to 15 characters without an exponent are at most 15 digits: they always fit.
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

/** The value as JSON text, with the numbers as they came and the keys in their order. */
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
 * It goes seeing all the rows and at the end says the columns. It keeps per column only which
 * classes of values it brings: it does not remember the values.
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
      // An empty text does not say which type the column is, as in a CSV.
      if (value === "") return;
      column.kinds |= TEXT;
      for (const mark of MARKS) if (!MARKED[mark].test(value)) column.unmarked.add(mark);
      column.texts.observe([value]);
    } else {
      column.kinds |= WHOLE;
      column.inexact ||= hasInexact(value);
    }
  }

  /** Walks a row and delivers each value that goes in a column. */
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

  /** What the texts of some column say without doubt: it holds for the whole file. */
  function evidence(): Evidence {
    const all = columns.map((column) => {
      const found = column.texts.evidence();
      // A text that ends up being text (a code, a version) does not say how numbers are written:
      // only the columns whose texts are all decimals with that mark count.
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

    /** The columns, with the types a person chose where they chose them. */
    table(overrides: Readonly<Record<string, CommonType>>): JsonTable {
      // What only brings nulls or empties where other rows bring an object already has its columns.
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
        // A column of JSON numbers asked to be read another way still brings its point.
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
              // A column that did not stay only brings nulls or empties.
              if (value === null || value === nullText || isEmpty(value)) return;
              // The first pass saw all the rows: this is a file that changed.
              throw new SourceError("unavailable", "The file changed while it was being read");
            }
            if (value === null || value === nullText) return;
            const type = typed[index]?.type;
            if (type === "json") cells[index] = jsonText(value);
            else if (typeof value === "string") cells[index] = value;
            else if (value instanceof JsonNumber && type !== undefined && NUMERIC.has(type)) {
              // Next to texts with a decimal comma, the number is written like them: they are read
              // together.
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
