/**
 * Cómo se lee un archivo con filas y columnas: los campos que lo dicen (el separador, si la primera
 * fila trae los nombres, la codificación, cómo se escriben los números, qué texto es vacío, en un
 * libro de Excel qué hoja y en un JSON dónde están las filas y cuánto se aplanan) y esas opciones ya validadas, en la forma en que las usa el lector
 * (`file-reader.ts`).
 *
 * Los comparten los conectores que leen un archivo, lo suba una persona o se lea de afuera: el
 * mismo archivo se lee con las mismas opciones y da la misma tabla. Los campos son del recurso, y
 * de ellos sale el formulario de cada conector, que no trae pantalla propia.
 */
import type { ResourceField } from "@mixto/connectors";

export const DELIMITERS = ["auto", "comma", "semicolon", "tab", "pipe"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

/** Las codificaciones que el lector de texto sabe leer, con su nombre del estándar de la web. */
export const ENCODINGS = ["utf-8", "windows-1252"] as const;
export type Encoding = (typeof ENCODINGS)[number];

/** `plain`: punto decimal y sin separador de miles, así que `2,500` no es un número. */
export const DECIMAL_SEPARATORS = ["auto", "point", "comma", "plain"] as const;
export type DecimalSeparator = (typeof DECIMAL_SEPARATORS)[number];
/** `iso`: solo se leen las fechas año-mes-día. */
export const DATE_ORDERS = ["auto", "dmy", "mdy", "iso"] as const;
export type DateOrder = (typeof DATE_ORDERS)[number];

/**
 * Lo guardado antes de que la marca decimal y el orden de las fechas se pudieran sacar de los
 * valores (ADR 0238). «Punto» venía puesto, así que nadie sabe si se eligió: la carga se sigue
 * leyendo como entonces (sin separador de miles y solo fechas año-mes-día) hasta que alguien elija.
 * Un `2,500` en una columna numérica sigue fallando y avisa, en vez de pasar a leerse 2500.
 */
export function readAsBefore(stored: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    ...stored,
    decimalSeparator: stored.decimalSeparator === "comma" ? "comma" : "plain",
    dateOrder: "iso",
  };
}

/** Los niveles de objetos de un JSON que se abren en columnas si no se dice otra cosa. */
export const DEFAULT_FLATTEN_DEPTH = 3;

/** Las extensiones de un archivo de texto con filas y columnas. Van sin punto. */
export const TEXT_FILE_EXTENSIONS = ["csv", "tsv", "txt"] as const;
/** Las extensiones de un libro de Excel que se lee. Van sin punto. */
export const WORKBOOK_FILE_EXTENSIONS = ["xlsx"] as const;

/** Las extensiones de un documento JSON y de un archivo JSON Lines. Van sin punto. */
export const JSON_FILE_EXTENSIONS = ["json"] as const;
export const JSON_LINES_FILE_EXTENSIONS = ["jsonl", "ndjson"] as const;

/**
 * Cómo se lee un archivo: como texto separado por un carácter, como libro de Excel, como un
 * documento JSON o como JSON Lines (un objeto por línea).
 */
export type FileKind = "text" | "workbook" | "json" | "jsonl";

/** Cómo se lee un archivo por la extensión de su nombre, o `undefined` si no se sabe. */
export function fileKindOf(name: string): FileKind | undefined {
  const dot = name.lastIndexOf(".");
  const extension = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  if ((TEXT_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "text";
  if ((WORKBOOK_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "workbook";
  if ((JSON_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "json";
  if ((JSON_LINES_FILE_EXTENSIONS as readonly string[]).includes(extension)) return "jsonl";
  return undefined;
}

/** Los campos con que se dice cómo leer un archivo de texto con filas y columnas. */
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

/** Las opciones de un archivo, ya validadas por el contrato contra los campos del manifiesto. */
export interface FileOptions {
  readonly delimiter: Delimiter;
  readonly header: boolean;
  readonly encoding: Encoding;
  readonly decimalSeparator: DecimalSeparator;
  readonly dateOrder: DateOrder;
  readonly nullText: string | null;
  /** La hoja de un libro que se lee, o `null` para la primera visible. */
  readonly sheet: string | null;
  /** El camino a la lista de filas de un JSON, separado por puntos. Sin él, la lista es el archivo. */
  readonly recordsPath?: string | null;
  /** Cuántos niveles de objetos de un JSON se abren en columnas. */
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
