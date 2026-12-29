/**
 * How a file with rows and columns is read: the fields that say it (the separator, whether the first row
 * brings the names, the encoding, how numbers are written, which text is empty, in an Excel workbook which
 * sheet and in a JSON where the rows are and how much they are flattened) and those options already
 * validated, in the form the reader uses them (`file-reader.ts`).
 *
 * They are shared by the connectors that read a file, whether a person uploads it or it is read from outside:
 * the same file is read with the same options and gives the same table. The fields belong to the resource,
 * and from them comes the form of each connector, which brings no screen of its own.
 */
import type { ResourceField } from "@mixto/connectors";

export const DELIMITERS = ["auto", "comma", "semicolon", "tab", "pipe"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/** The encodings the text reader knows how to read, with their name of the web standard. */
export const ENCODINGS = ["utf-8", "windows-1252"] as const;
export type Encoding = (typeof ENCODINGS)[number];

/** `plain`: decimal point and no thousands separator, so `2,500` is not a number. */
export const DECIMAL_SEPARATORS = ["auto", "point", "comma", "plain"] as const;
export type DecimalSeparator = (typeof DECIMAL_SEPARATORS)[number];
/** `iso`: only year-month-day dates are read. */
export const DATE_ORDERS = ["auto", "dmy", "mdy", "iso"] as const;
export type DateOrder = (typeof DATE_ORDERS)[number];

/**
 * What was stored before the decimal mark and the order of dates could be taken from the values
 * (ADR 0238). "Point" came set, so nobody knows whether it was chosen: the load is still read as
 * then (without a thousands separator and only year-month-day dates) until someone chooses. A
 * `2,500` in a numeric column still fails and warns, instead of coming to be read 2500.
 */
export function readAsBefore(stored: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    ...stored,
    decimalSeparator: stored.decimalSeparator === "comma" ? "comma" : "plain",
    dateOrder: "iso",
  };
}

/** The levels of objects of a JSON that are opened into columns if nothing else is said. */
export const DEFAULT_FLATTEN_DEPTH = 3;

/** The extensions of a text file with rows and columns. They go without a dot. */
export const TEXT_FILE_EXTENSIONS = ["csv", "tsv", "txt"] as const;
/** The extensions of an Excel workbook that is read. They go without a dot. */
export const WORKBOOK_FILE_EXTENSIONS = ["xlsx"] as const;

/** The extensions of a JSON document and of a JSON Lines file. They go without a dot. */
export const JSON_FILE_EXTENSIONS = ["json"] as const;
export const JSON_LINES_FILE_EXTENSIONS = ["jsonl", "ndjson"] as const;

/**
 * How a file is read: as text separated by a character, as an Excel workbook, as a JSON document or
 * as JSON Lines (one object per line).
 */
export type FileKind = "text" | "workbook" | "json" | "jsonl";

/** How a file is read by the extension of its name, or `undefined` if it is not known. */
export function fileKindOf(name: string): FileKind | undefined {
  const dot = name.lastIndexOf(".");
  const extension = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  if ((TEXT_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "text";
  if ((WORKBOOK_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "workbook";
  if ((JSON_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "json";
  if ((JSON_LINES_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "jsonl";
  return undefined;
}

/** The fields that say how to read a text file with rows and columns. */
export const FILE_READ_FIELDS = [
  {
    key: "delimiter",
    kind: "select",
    label: { en: "Separator", es: "Separador" },
    help: {
      en: "What splits one value from the next. Automatic looks at the first lines.",
      es: "Lo que separa un valor del siguiente. En automático se mira por las primeras líneas.",
    },
    required: false,
    default: "auto",
    options: [
      { value: "auto", label: { en: "Automatic", es: "Automático" } },
      { value: "comma", label: { en: "Comma (,)", es: "Coma (,)" } },
      { value: "semicolon", label: { en: "Semicolon (;)", es: "Punto y coma (;)" } },
      { value: "tab", label: { en: "Tab", es: "Tabulación" } },
      { value: "pipe", label: { en: "Vertical bar (|)", es: "Barra vertical (|)" } },
    ],
  },
  {
    key: "header",
    kind: "boolean",
    label: {
      en: "The first row has the column names",
      es: "La primera fila trae los nombres de las columnas",
    },
    required: false,
    default: true,
  },
  {
    key: "encoding",
    kind: "select",
    label: { en: "Text encoding", es: "Codificación del texto" },
    help: {
      en: "Change it if accents and other letters look wrong.",
      es: "Cámbiala si las tildes y otras letras se ven mal.",
    },
    required: false,
    advanced: true,
    default: "utf-8",
    options: [
      { value: "utf-8", label: { en: "UTF-8", es: "UTF-8" } },
      {
        value: "windows-1252",
        label: { en: "Western (Windows-1252)", es: "Occidental (Windows-1252)" },
      },
    ],
  },
  {
    key: "decimalSeparator",
    kind: "select",
    label: { en: "Decimal mark", es: "Marca decimal" },
    help: {
      en: "How the file writes numbers. Automatic works it out from the values and, when they are not enough, leaves the column as text. It does not apply to Excel. In JSON it applies to numbers written between quotes.",
      es: "Cómo escribe los números el archivo. Automático lo saca de los valores y, si no alcanzan, deja la columna como texto. En Excel no se usa. En JSON vale para los números escritos entre comillas.",
    },
    required: false,
    advanced: true,
    default: "auto",
    options: [
      { value: "auto", label: { en: "Automatic", es: "Automático" } },
      { value: "point", label: { en: "Point (1,234.5)", es: "Punto (1,234.5)" } },
      { value: "comma", label: { en: "Comma (1.234,5)", es: "Coma (1.234,5)" } },
      {
        value: "plain",
        label: {
          en: "Point, no thousands separator (1234.5)",
          es: "Punto, sin separador de miles (1234.5)",
        },
      },
    ],
  },
  {
    key: "dateOrder",
    kind: "select",
    label: { en: "Date order", es: "Orden de las fechas" },
    help: {
      en: "For dates like 03/04/2026. Automatic works it out from the values and, when they are not enough, leaves the column as text. Dates written year-month-day are always read.",
      es: "Para fechas como 03/04/2026. Automático lo saca de los valores y, si no alcanzan, deja la columna como texto. Las fechas año-mes-día se leen siempre.",
    },
    required: false,
    advanced: true,
    default: "auto",
    options: [
      { value: "auto", label: { en: "Automatic", es: "Automático" } },
      { value: "dmy", label: { en: "Day, month, year", es: "Día, mes, año" } },
      { value: "mdy", label: { en: "Month, day, year", es: "Mes, día, año" } },
      {
        value: "iso",
        label: { en: "Only year-month-day (2026-12-31)", es: "Solo año-mes-día (2026-12-31)" },
      },
    ],
  },
  {
    key: "nullText",
    kind: "text",
    label: { en: "Text that means empty", es: "Texto que significa vacío" },
    help: {
      en: "A value written exactly like this is read as empty, for example NA or -.",
      es: "Un valor escrito exactamente así se lee como vacío, por ejemplo NA o -.",
    },
    required: false,
    advanced: true,
    maxLength: 40,
    example: "NA",
  },
  {
    key: "sheet",
    kind: "text",
    label: { en: "Sheet", es: "Hoja" },
    help: {
      en: "Only for an Excel workbook: the name of the sheet to read, written exactly as in the workbook. Empty reads the first visible sheet.",
      es: "Solo para un libro de Excel: el nombre de la hoja que se lee, escrito igual que en el libro. Vacío lee la primera hoja visible.",
    },
    required: false,
    maxLength: 100,
    example: "Ventas",
  },
  {
    key: "recordsPath",
    kind: "text",
    label: { en: "Where the rows are (JSON)", es: "Dónde están las filas (JSON)" },
    help: {
      en: "Only for a JSON file that is an object: the property that holds the list of rows, like data, or data.items if it is deeper. Leave it empty when the file is the list itself.",
      es: "Solo para un JSON que es un objeto: la propiedad que tiene la lista de filas, como datos, o datos.items si está más adentro. Déjalo vacío si el archivo es la lista misma.",
    },
    required: false,
    maxLength: 500,
    example: "datos",
  },
  {
    key: "flattenDepth",
    kind: "integer",
    label: { en: "Levels to flatten (JSON)", es: "Niveles a aplanar (JSON)" },
    help: {
      en: "Only for JSON. A nested object becomes columns named cliente.nombre, down to this many levels. Deeper, and lists, stay as one JSON column. 0 leaves every nested value as JSON.",
      es: "Solo para JSON. Un objeto anidado se vuelve columnas con nombre cliente.nombre, hasta esta cantidad de niveles. Más abajo, y las listas, quedan en una sola columna JSON. Con 0 todo lo anidado queda como JSON.",
    },
    required: false,
    default: DEFAULT_FLATTEN_DEPTH,
    min: 0,
    max: 10,
    advanced: true,
  },
] as const satisfies readonly ResourceField[];

/** The options of a file, already validated by the contract against the manifest fields. */
export interface FileOptions {
  readonly delimiter: Delimiter;
  readonly header: boolean;
  readonly encoding: Encoding;
  readonly decimalSeparator: DecimalSeparator;
  readonly dateOrder: DateOrder;
  readonly nullText: string | null;
  /** The sheet of a workbook that is read, or `null` for the first visible one. */
  readonly sheet: string | null;
  /** The path to the list of rows of a JSON, separated by dots. Without it, the list is the file. */
  readonly recordsPath?: string | null;
  /** How many levels of objects of a JSON are opened into columns. */
  readonly flattenDepth?: number;
}

function pick<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
  fallback: T[number],
): T[number] {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T[number])
    : fallback;
}

export function fileOptionsOf(values: Readonly<Record<string, unknown>>): FileOptions {
  const { nullText, sheet, recordsPath, flattenDepth } = values;
  return {
    delimiter: pick(values.delimiter, DELIMITERS, "auto"),
    header: values.header !== false,
    encoding: pick(values.encoding, ENCODINGS, "utf-8"),
    decimalSeparator: pick(values.decimalSeparator, DECIMAL_SEPARATORS, "auto"),
    dateOrder: pick(values.dateOrder, DATE_ORDERS, "auto"),
    nullText: typeof nullText === "string" && nullText !== "" ? nullText : null,
    sheet: typeof sheet === "string" && sheet !== "" ? sheet : null,
    recordsPath: typeof recordsPath === "string" ? recordsPath.trim() || null : null,
    flattenDepth: typeof flattenDepth === "number" ? flattenDepth : DEFAULT_FLATTEN_DEPTH,
  };
}
