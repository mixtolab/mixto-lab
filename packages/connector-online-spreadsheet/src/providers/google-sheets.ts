/**
 * El adaptador de Google Sheets: lo único del conector que sabe de ese proveedor.
 *
 * Cómo se identifica: con una cuenta de servicio. Su llave firma un pedido (JWT, RS256) que el
 * proveedor cambia por una ficha de acceso de corta vida. Esa cuenta solo ve las planillas que
 * alguien comparte con ella: la persona elige cuáles dándole acceso de lector, y el conector no
 * puede ver ninguna otra. La lectura de la llave y la firma son las que usa el conector de la
 * bodega, del paquete compartido (`@mixto/source-kit/service-account`): es la misma credencial.
 *
 * El permiso que se pide es el de solo lectura de planillas (`ACCESS_SCOPE`), el más chico que
 * deja leer valores. Con él, el proveedor rechaza toda escritura aunque la cuenta sea editora de
 * la planilla.
 *
 * Cómo lee (ADR 0128): `spreadsheets.values.get` con los valores calculados y sin formato
 * (`UNFORMATTED_VALUE`) y las fechas y horas como número de serie (`SERIAL_NUMBER`: los días desde
 * el 30 de diciembre de 1899, sin zona, igual en cualquier idioma). Un número llega como número
 * (sin símbolos de moneda ni separadores de miles que dependan del idioma de la planilla) y un sí
 * o no como booleano. Pero un número de serie es un número como cualquier otro: qué celda es una
 * fecha lo dice su formato (`effectiveFormat.numberFormat.type`: `DATE`, `TIME`, `DATE_TIME`), y se
 * pide con `spreadsheets.get`, con el mismo permiso.
 *
 * Valores y formatos son dos pedidos, y dos pedidos no son una foto. Por eso el pedido de celdas
 * trae, de cada celda, su formato **y su valor** (`effectiveValue`) en la misma respuesta, y cada
 * valor se compara con el de la lectura de valores: un formato solo se usa con el valor que lo
 * acompañaba. Y como dos filas idénticas no se distinguen por sus valores, cada intento pide
 * primero el tamaño de la cuadrícula de la hoja, y cada pedido de celdas lo trae de nuevo: insertar
 * o borrar una fila o una columna lo cambia siempre. Si alguna celda difiere o el tamaño cambió, la
 * planilla cambió en medio y se lee todo de nuevo, hasta tres veces. Una hoja sin ningún número
 * no pide celdas (una fecha llega como número). Las celdas se piden solo de las columnas que traen
 * algún número, sin sangría (`prettyPrint=false`) y, si no caben en el tope de una respuesta, por
 * trozos de filas. El proveedor omite las celdas vacías del final de cada fila y las filas vacías
 * del final: el lector lo toma en cuenta.
 *
 * La prueba de conexión, y solo ella, pide además un segundo permiso, también de solo lectura
 * (`FILES_SCOPE`: ver los datos de los archivos compartidos con la cuenta, no su contenido), para
 * una sola cosa: ver si la cuenta puede editar alguna planilla (`capabilities.canEdit` de la API
 * de archivos). Va con una ficha aparte: la que usan la carga, la vista previa y el refresco
 * nunca lleva ese permiso. Esa API es otro servidor que el de planillas (`driveUrl`).
 *
 * Lo que nunca sale: la llave, el pedido firmado y la ficha de acceso. Ningún mensaje de error
 * repite una respuesta del proveedor, y de las planillas que la cuenta ve en esa revisión no se
 * pide ni se guarda ningún nombre, identificador ni dirección: solo si pueden editarse.
 */
import {
  type ConnectorField,
  type ConnectorLog,
  type ConnectorNetwork,
  type FieldValues,
  SourceError,
} from "@mixto/connectors";
import {
  ASSERTION_LIFETIME_SECONDS,
  parseCredentials,
  signAssertion,
} from "@mixto/source-kit/service-account";
import {
  discardBody,
  errorForStatus,
  MAX_RESPONSE_BYTES,
  parseJson,
  readBody,
  request,
  untilAborted,
} from "../http";
import type { Cell, Grid, GridTarget, ProviderSession, SheetsProvider } from "../provider";
import { canonicalRange, cornerOf, type DateKind, rectangleOf, textOfSerial } from "./serial-dates";

export const GOOGLE_SHEETS_ID = "google-sheets";

/** Dirección pública de la API de planillas. Se usa cuando el campo queda vacío. */
export const DEFAULT_API_URL = "https://sheets.googleapis.com";
/** Dirección pública donde se pide la ficha de acceso. Se usa cuando el campo queda vacío. */
export const DEFAULT_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** El permiso que se pide con la ficha de acceso: leer planillas, nada más. */
export const ACCESS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
/**
 * El segundo permiso, solo para la prueba de conexión: ver los datos (no el contenido) de los
 * archivos compartidos con la cuenta. Es de solo lectura y el más chico que entrega
 * `capabilities.canEdit`.
 */
export const FILES_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";
/** Dirección pública de la API de archivos. Se usa cuando el campo queda vacío. */
export const DEFAULT_FILES_URL = "https://www.googleapis.com";
/** El tipo de archivo de una planilla, para listar solo planillas. */
export const SPREADSHEET_FILE_TYPE = "application/vnd.google-apps.spreadsheet";
/** Cuántos archivos se piden por página al revisar permisos (el proveedor da hasta 1.000). */
const FILES_PAGE = 100;

/** Tope del archivo de la credencial: una llave de servicio pesa unos 2.500 caracteres. */
const CREDENTIALS_MAX_LENGTH = 20_000;
/** Cuánto antes de que venza se pide una ficha nueva, en milisegundos. */
const RENEW_BEFORE_MS = 60_000;
/** Lo más que se lee de la respuesta de un error, que solo se mira para clasificarlo. */
const ERROR_BODY_BYTES = 64 * 1024;

const ONLY_HERE = { field: "provider", equals: GOOGLE_SHEETS_ID } as const;

/** Los campos de la conexión que son de este proveedor. */
export const GOOGLE_SHEETS_FIELDS = [
  {
    key: "credentials",
    kind: "secret",
    label: { en: "Service account key file", es: "Archivo de llave de la cuenta de servicio" },
    help: {
      en: "Paste the whole JSON file of a service account. Share each spreadsheet you want to read with that account as a reader only: it is the only way the product can see it, and it never writes.",
      es: "Pega el archivo JSON completo de una cuenta de servicio. Comparte con esa cuenta, solo como lectora, cada planilla que quieras leer: es la única forma en que el producto la ve, y nunca escribe.",
    },
    required: true,
    multiline: true,
    maxLength: CREDENTIALS_MAX_LENGTH,
    visibleWhen: ONLY_HERE,
  },
  {
    key: "apiUrl",
    kind: "text",
    format: "web_address",
    label: { en: "API address", es: "Dirección de la API" },
    help: {
      en: "Leave empty to use the public address of the service.",
      es: "Déjala vacía para usar la dirección pública del servicio.",
    },
    required: false,
    advanced: true,
    example: "https://api.ejemplo.test",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "tokenUrl",
    kind: "text",
    format: "web_address",
    label: { en: "Access token address", es: "Dirección de la ficha de acceso" },
    help: {
      en: "Where the key is exchanged for a short-lived access token. Leave empty to use the public address.",
      es: "Donde la llave se cambia por una ficha de acceso de corta vida. Déjala vacía para usar la dirección pública.",
    },
    required: false,
    advanced: true,
    example: "https://acceso.ejemplo.test/ficha",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "driveUrl",
    kind: "text",
    format: "web_address",
    label: { en: "Files API address", es: "Dirección de la API de archivos" },
    help: {
      en: "Where the connection test asks whether the account can edit a spreadsheet. Leave empty to use the public address of the service.",
      es: "Donde la prueba de conexión pregunta si la cuenta puede editar una planilla. Déjala vacía para usar la dirección pública del servicio.",
    },
    required: false,
    advanced: true,
    example: "https://archivos.ejemplo.test",
    visibleWhen: ONLY_HERE,
  },
  {
    key: "allowPlainHttp",
    kind: "boolean",
    label: { en: "Allow addresses without encryption", es: "Permitir direcciones sin cifrado" },
    help: {
      en: "With http the traffic, credential included, travels in the clear. Use it only on a network you trust.",
      es: "Con http el tráfico, credencial incluida, viaja sin cifrar. Úsalo solo en una red de confianza.",
    },
    required: false,
    default: false,
    advanced: true,
    visibleWhen: ONLY_HERE,
  },
] as const satisfies readonly ConnectorField[];

function invalid(message: string): SourceError {
  return new SourceError("configuration", message);
}

function textOf(config: FieldValues, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Una dirección escrita por la persona: `https`, o `http` solo si lo permitió. */
function addressOf(
  text: string | undefined,
  fallback: string,
  what: string,
  allowPlainHttp: boolean,
): URL {
  let url: URL;
  try {
    url = new URL(text ?? fallback);
  } catch {
    throw invalid(`The ${what} is not a valid address`);
  }
  const secure = url.protocol === "https:";
  if (!secure && !(url.protocol === "http:" && allowPlainHttp)) {
    throw invalid(`The ${what} must use https, or allow addresses without encryption`);
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw invalid(`The ${what} cannot carry a user, a password or parameters`);
  }
  return url;
}

function targetOfUrl(url: URL): { host: string; port: number } {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}

// ── Lo que escribe la persona ──────────────────────────────────────────────────────────

const SPREADSHEET_ID = /^[A-Za-z0-9_-]{10,128}$/;
const SHEET_URL_HOST = "docs.google.com";
const SHEET_URL_PATH = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{10,128})(?:\/|$)/;
/** Lo más que mide el nombre de una hoja. */
const SHEET_NAME_MAX = 100;
// Una celda (`B2`), un rango (`A1:D500`), columnas (`A:D`) o filas (`3:20`).
const RANGE = /^(?:[A-Za-z]{1,3}[0-9]{0,7}(?::[A-Za-z]{1,3}[0-9]{0,7})?|[0-9]{1,7}:[0-9]{1,7})$/;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

function spreadsheetOf(text: string): string {
  const clean = text.trim();
  if (SPREADSHEET_ID.test(clean)) return clean;
  let url: URL | undefined;
  try {
    url = new URL(clean);
  } catch {
    url = undefined;
  }
  if (url !== undefined && url.protocol === "https:" && url.hostname === SHEET_URL_HOST) {
    const match = SHEET_URL_PATH.exec(url.pathname);
    if (match?.[1] !== undefined) return match[1];
  }
  // No se repite lo escrito: puede ser una dirección con un permiso de enlace.
  throw invalid("The spreadsheet is not an identifier or an address of the provider");
}

function targetOf(options: {
  readonly spreadsheet: string;
  readonly sheet: string;
  readonly range: string;
}): GridTarget {
  const sheet = options.sheet.trim();
  if (sheet === "" || sheet.length > SHEET_NAME_MAX || CONTROL.test(sheet)) {
    throw invalid("The sheet name is not valid");
  }
  const written = options.range.trim().replaceAll("$", "");
  if (written !== "" && !RANGE.test(written)) throw invalid("The range is not valid");
  // El rango se pide ordenado (`D10:A1` es `A1:D10`): la esquina de donde llegan los valores, que
  // es de donde se piden los formatos, no depende de cómo lea el proveedor un rango al revés. El
  // que no se puede ubicar (`A:D5`) no se pide.
  const range = written === "" ? null : canonicalRange(written);
  if (written !== "" && range === null) throw invalid("The range is not valid");
  return { spreadsheet: spreadsheetOf(options.spreadsheet), sheet, range };
}

/** El rango en la notación del proveedor: `'Hoja'!A1:D500`, con el nombre entre comillas. */
function a1Of(target: GridTarget): string {
  const name = `'${target.sheet.replaceAll("'", "''")}'`;
  return target.range === null ? name : `${name}!${target.range}`;
}

// ── Valores ────────────────────────────────────────────────────────────────────────────

/** Cuántas veces se lee una hoja que cambia mientras se lee, contando la primera. */
export const MAX_READ_ATTEMPTS = 3;

/**
 * El tamaño de la cuadrícula de la hoja: cuántas filas y columnas tiene, con datos o sin ellos.
 * Insertar o borrar una fila o una columna lo cambia siempre. Se pide solo antes de leer los
 * valores y otra vez en cada pedido de celdas: si es el mismo en todos, nada se corrió entre
 * ellos, aunque las filas corridas fueran idénticas a sus vecinas.
 */
const SIZE_FIELDS = "properties(gridProperties(rowCount,columnCount))";

/**
 * Qué se pide de cada celda: su valor (un número, un texto, un sí o no, o el tipo de su error) y
 * el tipo de su formato. Nada más: ni el patrón del formato ni el mensaje de un error. Y la esquina
 * de cada bloque, para saber de qué rango es, y el tamaño de la cuadrícula. Con una máscara, el
 * proveedor ignora `includeGridData`.
 */
const CELL_FIELDS =
  `sheets(${SIZE_FIELDS},data(startRow,startColumn,rowData(values(` +
  "effectiveValue(numberValue,stringValue,boolValue,errorValue/type)," +
  "effectiveFormat/numberFormat/type))))";

/**
 * Cuánto se busca que pese la respuesta de un pedido de celdas: la mitad del tope de una
 * respuesta, para que una hoja más densa de lo calculado todavía quepa. Si no cabe, el trozo se
 * parte en dos.
 */
const CELLS_TARGET_BYTES = MAX_RESPONSE_BYTES / 2;
/** Lo más que pesa una celda en la respuesta, sin su valor: las llaves y el formato más largo. */
const CELL_OVERHEAD_BYTES = 100;
/** Cuántos rangos de columnas lleva un pedido de celdas, y cuánto mide su texto en la dirección. */
const MAX_COLUMN_RUNS = 12;
const MAX_RANGES_CHARS = 2000;

/** Lo que dice el formato de una celda de cada lugar de la lectura: fila y columna desde cero. */
type Kinds = (DateKind | undefined)[][];

const DATE_KINDS: ReadonlySet<string> = new Set<DateKind>(["DATE", "TIME", "DATE_TIME"]);

function unavailable(message: string): SourceError {
  return new SourceError("unavailable", message);
}

/** Las filas de una respuesta de valores, tal como vienen. */
function rowsOf(text: string): unknown[][] {
  const json = parseJson(text);
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    throw unavailable("The service answered something that is not a range");
  }
  const { values } = json as { values?: unknown };
  if (values === undefined) return [];
  if (!Array.isArray(values))
    throw unavailable("The service answered something that is not a range");
  return values.map((row: unknown): unknown[] => {
    if (!Array.isArray(row))
      throw unavailable("The service answered something that is not a range");
    return row;
  });
}

/** Un tramo de columnas seguidas de la lectura, desde cero y con las dos puntas adentro. */
interface Run {
  readonly from: number;
  readonly to: number;
}

/**
 * Las columnas que traen algún número, en tramos de columnas seguidas: solo de ellas se piden las
 * celdas, porque solo un número puede ser una fecha. Si los tramos son muchos se juntan los más
 * cercanos (el pedido lleva un rango por tramo y la dirección tiene un largo): las columnas de
 * texto que quedan adentro se piden y se comparan igual.
 */
function numericRuns(rows: readonly (readonly unknown[])[], rangeChars: number): Run[] {
  const numeric: boolean[] = [];
  for (const row of rows) {
    for (let c = 0; c < row.length; c += 1) if (typeof row[c] === "number") numeric[c] = true;
  }
  const runs: { from: number; to: number }[] = [];
  for (let c = 0; c < numeric.length; c += 1) {
    if (numeric[c] !== true) continue;
    const last = runs.at(-1);
    if (last !== undefined && last.to === c - 1) last.to = c;
    else runs.push({ from: c, to: c });
  }
  const most = Math.max(1, Math.min(MAX_COLUMN_RUNS, Math.floor(MAX_RANGES_CHARS / rangeChars)));
  while (runs.length > most) {
    // Se cierra el hueco más chico entre dos tramos.
    let at = 1;
    for (let index = 2; index < runs.length; index += 1) {
      const gap = (runs[index]?.from ?? 0) - (runs[index - 1]?.to ?? 0);
      if (gap < (runs[at]?.from ?? 0) - (runs[at - 1]?.to ?? 0)) at = index;
    }
    const left = runs[at - 1];
    const right = runs[at];
    if (left === undefined || right === undefined) break;
    left.to = right.to;
    runs.splice(at, 1);
  }
  return runs;
}

/** Cuánto puede pesar, a lo más, una fila en la respuesta de celdas: para el primer trozo. */
function heaviestRow(row: readonly unknown[], runs: readonly Run[]): number {
  let bytes = 0;
  for (const run of runs) {
    bytes += 16;
    for (let c = run.from; c <= run.to; c += 1) {
      const value = row[c];
      bytes += CELL_OVERHEAD_BYTES;
      if (typeof value === "string") bytes += Buffer.byteLength(JSON.stringify(value));
      else if (typeof value === "number") bytes += String(value).length;
    }
  }
  return bytes;
}

/**
 * Dice si lo que trae una celda del pedido de celdas es el valor que trajo la lectura de valores
 * en ese lugar. Un número, un texto y un sí o no tienen que ser idénticos. Una celda vacía en una
 * tiene que estar vacía (o ser un texto vacío) en la otra. Un error se compara por lo que es (un
 * texto en la lectura de valores, un error aquí) y no por su texto, que la documentación no dice
 * que sea el mismo en los dos pedidos.
 */
function sameValue(value: unknown, cell: unknown): boolean {
  if (cell !== null && cell !== undefined && typeof cell !== "object") {
    throw unavailable("The service answered something that is not a cell");
  }
  const seen = (cell as { effectiveValue?: unknown } | null | undefined)?.effectiveValue;
  if (seen !== null && seen !== undefined && typeof seen !== "object") {
    throw unavailable("The service answered a value of an unknown kind");
  }
  const { numberValue, stringValue, boolValue, errorValue } = (seen ?? {}) as {
    numberValue?: unknown;
    stringValue?: unknown;
    boolValue?: unknown;
    errorValue?: unknown;
  };
  if (typeof value === "number") return numberValue === value;
  if (typeof value === "boolean") return boolValue === value;
  if (typeof value === "string" && value !== "") {
    if (errorValue !== undefined && errorValue !== null) return true;
    return stringValue === value;
  }
  // Vacía: sin valor en la celda, o un texto vacío (lo que da una fórmula que no muestra nada).
  if (numberValue !== undefined || boolValue !== undefined) return false;
  if (errorValue !== undefined && errorValue !== null) return false;
  return stringValue === undefined || stringValue === "";
}

/** Qué clase de valor es, sin el valor: lo único de una celda que puede ir al registro. */
type ValueKind = "number" | "text" | "boolean" | "error" | "empty" | "other";

/** La clase del valor que trajo la lectura de valores. */
function readKind(value: unknown): ValueKind {
  if (value === null || value === undefined || value === "") return "empty";
  if (typeof value === "number") return "number";
  if (typeof value === "string") return "text";
  if (typeof value === "boolean") return "boolean";
  return "other";
}

/** La clase del valor que trae una celda del pedido de celdas. */
function answeredKind(cell: unknown): ValueKind {
  const seen = (cell as { effectiveValue?: Record<string, unknown> | null } | null | undefined)
    ?.effectiveValue;
  if (seen === null || seen === undefined) return "empty";
  if (seen.numberValue !== undefined) return "number";
  if (seen.boolValue !== undefined) return "boolean";
  if (seen.errorValue !== undefined && seen.errorValue !== null) return "error";
  if (seen.stringValue === undefined || seen.stringValue === "") return "empty";
  return typeof seen.stringValue === "string" ? "text" : "other";
}

/**
 * En qué se notó que la planilla cambió mientras se leía, para el registro: el tamaño de la
 * cuadrícula, o una celda (su fila y su columna dentro de lo leído, desde 1, y la clase de valor
 * de cada lado). Nunca un valor de la planilla.
 */
type Difference =
  | { readonly changed: "size" }
  | {
      readonly changed: "cell";
      readonly row: number;
      readonly column: number;
      readonly read: ValueKind;
      readonly answered: ValueKind;
    };

/** El tipo del formato de una celda del pedido de celdas, si es de fecha. */
function kindOf(cell: unknown): DateKind | undefined {
  const type = (cell as { effectiveFormat?: { numberFormat?: { type?: unknown } } } | null)
    ?.effectiveFormat?.numberFormat?.type;
  return typeof type === "string" && DATE_KINDS.has(type) ? (type as DateKind) : undefined;
}

/** Lo que trae una respuesta de `spreadsheets.get` de la hoja pedida. */
interface SheetAnswer {
  /** El tamaño de su cuadrícula, `filas x columnas`. */
  readonly size: string;
  /** Sus bloques de celdas, por la esquina donde empieza cada uno. */
  readonly blocks: Map<string, readonly unknown[]>;
}

/**
 * La hoja de una respuesta de `spreadsheets.get`: el tamaño de su cuadrícula y sus bloques de
 * celdas. Con `ranges`, el proveedor entrega solo lo que toca los rangos pedidos (su
 * documentación): tiene que venir una sola hoja, y con su tamaño. Si no, no se sabe de qué hoja
 * es lo que llegó ni si cambió de tamaño: `unavailable`.
 */
function sheetOf(text: string): SheetAnswer {
  const notGrid = () => unavailable("The service answered something that is not a grid");
  const json = parseJson(text);
  if (json === null || typeof json !== "object" || Array.isArray(json)) throw notGrid();
  const { sheets } = json as { sheets?: unknown };
  if (sheets !== undefined && !Array.isArray(sheets)) throw notGrid();
  const list = (sheets as unknown[] | undefined) ?? [];
  if (list.length !== 1) {
    throw unavailable("The service did not answer the sheet it was asked");
  }
  const grid = (
    list[0] as {
      properties?: { gridProperties?: { rowCount?: unknown; columnCount?: unknown } };
    } | null
  )?.properties?.gridProperties;
  const rowCount = grid?.rowCount;
  const columnCount = grid?.columnCount;
  if (
    typeof rowCount !== "number" ||
    typeof columnCount !== "number" ||
    !Number.isSafeInteger(rowCount) ||
    !Number.isSafeInteger(columnCount)
  ) {
    throw unavailable("The service did not say the size of the sheet");
  }
  const blocks = new Map<string, readonly unknown[]>();
  for (const sheet of list) {
    const data = (sheet as { data?: unknown } | null)?.data;
    if (data === undefined) continue;
    if (!Array.isArray(data)) throw notGrid();
    for (const block of data as unknown[]) {
      if (block === null || typeof block !== "object") throw notGrid();
      const { startRow, startColumn, rowData } = block as {
        startRow?: unknown;
        startColumn?: unknown;
        rowData?: unknown;
      };
      // Un valor que no se escribe vale cero, como en cualquier mensaje de este proveedor.
      if (typeof (startRow ?? 0) !== "number" || typeof (startColumn ?? 0) !== "number") {
        throw notGrid();
      }
      const corner = `${String(startRow ?? 0)}:${String(startColumn ?? 0)}`;
      if (blocks.has(corner)) {
        throw unavailable("The service answered more blocks than it was asked");
      }
      if (rowData !== undefined && !Array.isArray(rowData)) throw notGrid();
      blocks.set(corner, (rowData as unknown[] | undefined) ?? []);
    }
  }
  return { size: `${rowCount}x${columnCount}`, blocks };
}

function cellOf(value: unknown, kind: DateKind | undefined): Cell {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    // Un número que no es finito no existe en una planilla: se trata como vacío.
    if (!Number.isFinite(value)) return null;
    // Una fecha sale como texto ISO; lo que no cabe en su formato queda como el número.
    return (kind === undefined ? null : textOfSerial(value, kind)) ?? String(value);
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  throw unavailable("The service answered a value of an unknown kind");
}

function gridOf(rows: readonly (readonly unknown[])[], kinds: Kinds, bytes: number): Grid {
  return {
    rows: rows.map((row, r) => row.map((value, c) => cellOf(value, kinds[r]?.[c]))),
    bytes,
  };
}

// ── La sesión ──────────────────────────────────────────────────────────────────────────

function createSession(
  config: FieldValues,
  network: ConnectorNetwork,
  log?: ConnectorLog,
): ProviderSession {
  const allowPlainHttp = config.allowPlainHttp === true;
  const apiUrl = addressOf(
    textOf(config, "apiUrl"),
    DEFAULT_API_URL,
    "API address",
    allowPlainHttp,
  );
  const tokenUrl = addressOf(
    textOf(config, "tokenUrl"),
    DEFAULT_TOKEN_URL,
    "access token address",
    allowPlainHttp,
  );
  const key = parseCredentials(textOf(config, "credentials") ?? "");

  // Una ficha por permiso: la de lectura de planillas y la de la prueba de conexión no se mezclan.
  const current = new Map<string, { readonly value: string; readonly expiresAt: number }>();

  async function exchange(scope: string, signal: AbortSignal): Promise<string> {
    const assertion = signAssertion(key, {
      audience: tokenUrl.href,
      scope,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    const response = await request(
      network,
      tokenUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }).toString(),
      },
      signal,
    );
    if (response.status < 200 || response.status > 299) {
      await discardBody(response);
      // Un 4xx del cambio de ficha es la credencial: llave que no es de la cuenta, cuenta
      // borrada, reloj desfasado. Un 5xx es del proveedor.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        // Con el segundo permiso, la llave ya se aceptó para leer: lo que se rechaza es ese
        // permiso, no la credencial.
        if (scope === FILES_SCOPE) {
          throw new SourceError("permission", "The service did not grant the second permission", {
            sourceMessage: `HTTP ${response.status} on the access token exchange for the files`,
          });
        }
        throw new SourceError("authentication", "The service rejected the credential", {
          sourceMessage: `HTTP ${response.status} on the access token exchange`,
        });
      }
      throw errorForStatus(response.status, response.headers, "the access token exchange");
    }
    const body = await readBody(response, ERROR_BODY_BYTES, signal);
    const json = parseJson(body.text) as
      | { access_token?: unknown; expires_in?: unknown }
      | undefined;
    const token = json?.access_token;
    if (typeof token !== "string" || token === "") {
      throw new SourceError("unavailable", "The service answered no access token");
    }
    const seconds =
      typeof json?.expires_in === "number" && Number.isFinite(json.expires_in)
        ? json.expires_in
        : ASSERTION_LIFETIME_SECONDS;
    current.set(scope, { value: token, expiresAt: Date.now() + seconds * 1000 - RENEW_BEFORE_MS });
    return token;
  }

  async function token(scope: string, signal: AbortSignal): Promise<string> {
    const held = current.get(scope);
    if (held !== undefined && Date.now() < held.expiresAt) return held.value;
    return await exchange(scope, signal);
  }

  function spreadsheetUrl(id: string, tail: string): URL {
    const url = new URL(apiUrl.href);
    url.pathname = `${apiUrl.pathname.replace(/\/+$/, "")}/v4/spreadsheets/${id}${tail}`;
    return url;
  }

  /** Pide con la ficha de ese permiso; si el proveedor la rechaza, pide otra y vuelve a intentar. */
  async function authorized(url: URL, scope: string, signal: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const bearer = await token(scope, signal);
      const response = await request(
        network,
        url,
        {
          method: "GET",
          headers: { accept: "application/json", authorization: `Bearer ${bearer}` },
        },
        signal,
      );
      if (response.status !== 401 || attempt >= 1) return response;
      // La ficha venció o se revocó antes de lo esperado: se descarta y se pide una nueva.
      await discardBody(response);
      current.delete(scope);
    }
  }

  /** El error de una respuesta que no es de éxito, mirando el motivo que da el proveedor. */
  async function failure(
    response: Response,
    what: string,
    signal: AbortSignal,
  ): Promise<SourceError> {
    let status: unknown;
    try {
      const body = await readBody(response, ERROR_BODY_BYTES, signal);
      status = (parseJson(body.text) as { error?: { status?: unknown } } | undefined)?.error
        ?.status;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      status = undefined;
      if (!(error instanceof SourceError)) throw error;
    }
    if (status === "RESOURCE_EXHAUSTED") {
      return new SourceError("limit_exceeded", "The service is limiting the number of requests", {
        sourceMessage: `HTTP ${response.status} on ${what}: quota exceeded`,
      });
    }
    return errorForStatus(response.status, response.headers, what);
  }

  /** La dirección de la API de archivos. Se revisa solo al usarla: un error aquí no estorba a la lectura. */
  function filesUrl(path: string): URL {
    const base = addressOf(
      textOf(config, "driveUrl"),
      DEFAULT_FILES_URL,
      "files API address",
      allowPlainHttp,
    );
    const url = new URL(base.href);
    url.pathname = `${base.pathname.replace(/\/+$/, "")}/drive/v3/${path}`;
    return url;
  }

  /** Pide a la API de archivos con la ficha del segundo permiso. */
  async function askFiles(url: URL, signal: AbortSignal): Promise<unknown> {
    // La credencial solo viaja a un destino que la puerta a la red dejó pasar. Revisarlo es
    // preguntar por un nombre, y la puerta no recibe la señal: se espera sin pasar del plazo de la
    // revisión ni de la cancelación. Un nombre que no se resuelve no puede tumbar la prueba.
    await untilAborted(network.endpoint(targetOfUrl(url)), signal);
    const response = await authorized(url, FILES_SCOPE, signal);
    if (response.status < 200 || response.status > 299) {
      throw await failure(response, "the files of the account", signal);
    }
    const body = await readBody(response, MAX_RESPONSE_BYTES, signal);
    return parseJson(body.text);
  }

  return {
    targets: [targetOfUrl(apiUrl), targetOfUrl(tokenUrl)].filter(
      (target, index, all) =>
        all.findIndex((other) => other.host === target.host && other.port === target.port) ===
        index,
    ),

    async authenticate(signal) {
      await exchange(ACCESS_SCOPE, signal);
    },

    async checkRead(spreadsheet, signal) {
      const url = spreadsheetUrl(spreadsheet, "");
      url.searchParams.set("fields", "spreadsheetId");
      const response = await authorized(url, ACCESS_SCOPE, signal);
      if (response.status < 200 || response.status > 299) {
        throw await failure(response, "the spreadsheet", signal);
      }
      await discardBody(response);
    },

    async checkWrite(options) {
      const { spreadsheet, maxFiles, signal } = options;
      // Sin pedir nombres ni identificadores: de cada archivo solo importa si se puede editar.
      const editable = (entry: unknown): boolean => {
        const flag = (entry as { capabilities?: { canEdit?: unknown } } | null)?.capabilities
          ?.canEdit;
        // Un dato que no es sí o no no permite decir que no se puede editar.
        if (typeof flag !== "boolean") {
          throw new SourceError("unavailable", "The service did not say whether it can be edited");
        }
        return flag;
      };

      // Primero la planilla de prueba, si la hay: es lo que la persona eligió, y se revisa aunque
      // la cuenta vea más archivos que el tope.
      if (spreadsheet !== null) {
        const url = filesUrl(`files/${encodeURIComponent(spreadsheet)}`);
        url.searchParams.set("fields", "capabilities/canEdit");
        url.searchParams.set("supportsAllDrives", "true");
        if (editable(await askFiles(url, signal))) return "detected";
      }

      // Después, todas las planillas que la cuenta ve, hasta el tope.
      let seen = 0;
      let pageToken: string | undefined;
      for (;;) {
        const url = filesUrl("files");
        // También las de la papelera: siguen compartidas con la cuenta, y si las edita, puede
        // escribir. Dejarlas fuera sería decir `not_detected` sin haberlas mirado.
        url.searchParams.set("q", `mimeType='${SPREADSHEET_FILE_TYPE}'`);
        url.searchParams.set("fields", "nextPageToken,incompleteSearch,files/capabilities/canEdit");
        url.searchParams.set(
          "pageSize",
          String(Math.max(1, Math.min(FILES_PAGE, maxFiles - seen))),
        );
        url.searchParams.set("supportsAllDrives", "true");
        url.searchParams.set("includeItemsFromAllDrives", "true");
        url.searchParams.set("corpora", "allDrives");
        if (pageToken !== undefined) url.searchParams.set("pageToken", pageToken);
        const page = (await askFiles(url, signal)) as {
          files?: unknown;
          nextPageToken?: unknown;
          incompleteSearch?: unknown;
        } | null;
        if (page === null || typeof page !== "object" || !Array.isArray(page.files)) {
          throw new SourceError("unavailable", "The service answered something that is not a list");
        }
        // Solo una búsqueda que el proveedor dice completa permite decir que ninguna se edita. Si
        // dice que quedó incompleta, si no lo dice o si dice otra cosa, no se sabe si se vio todo.
        if (page.incompleteSearch !== false) {
          throw new SourceError(
            "unavailable",
            page.incompleteSearch === true
              ? "The service answered an incomplete list"
              : "The service did not say whether the list is complete",
          );
        }
        for (const entry of page.files) {
          if (editable(entry)) return "detected";
        }
        seen += page.files.length;
        if (page.nextPageToken === undefined || page.nextPageToken === null) {
          // Sin ninguna planilla que mirar no hay nada que decir: ni `not_detected`.
          if (seen === 0) return "unknown";
          return "not_detected";
        }
        if (typeof page.nextPageToken !== "string" || page.nextPageToken === "") {
          throw new SourceError("unavailable", "The service answered something that is not a list");
        }
        if (seen >= maxFiles) {
          throw new SourceError(
            "limit_exceeded",
            "The account sees more spreadsheets than the check looks at",
            {
              sourceMessage: `more than ${maxFiles} spreadsheets are shared with the account`,
            },
          );
        }
        pageToken = page.nextPageToken;
      }
    },

    async readGrid(target, options) {
      const { signal, maxBytes } = options;
      let used = 0;

      /**
       * El cuerpo de un pedido, con lo que queda del presupuesto: el menor entre el tope de una
       * respuesta y él. `null` si pasó del tope de una respuesta (no del presupuesto) y quien
       * llama dijo que puede partir el pedido: lo que pesó cuenta igual.
       */
      async function body(response: Response, splittable = false): Promise<string | null> {
        // Se pregunta `left < MAX` para que un presupuesto que no es un número caiga del lado del
        // tope. Los bytes de cada pedido de esta lectura cuentan, también los de las celdas.
        const left = maxBytes === undefined ? undefined : Math.max(0, maxBytes - used);
        const limited = left !== undefined && left < MAX_RESPONSE_BYTES;
        let over = false;
        try {
          const read = await readBody(
            response,
            limited ? left : MAX_RESPONSE_BYTES,
            signal,
            (limit) => {
              over = true;
              used += limit;
              return new SourceError(
                "limit_exceeded",
                limited
                  ? "The read went over the limit of bytes"
                  : "The answer is bigger than the limit",
                { sourceMessage: `the read went over ${limit} bytes` },
              );
            },
          );
          used += read.bytes;
          return read.text;
        } catch (error) {
          if (over && !limited && splittable) return null;
          throw error;
        }
      }

      async function values(): Promise<string> {
        const url = spreadsheetUrl(
          target.spreadsheet,
          `/values/${encodeURIComponent(a1Of(target))}`,
        );
        url.searchParams.set("majorDimension", "ROWS");
        url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
        url.searchParams.set("dateTimeRenderOption", "SERIAL_NUMBER");
        // Sin sangría ni saltos de línea: pesa menos, y el tope cuenta bytes.
        url.searchParams.set("prettyPrint", "false");
        const response = await authorized(url, ACCESS_SCOPE, signal);
        if (response.status < 200 || response.status > 299) {
          throw await failure(response, "the values of the range", signal);
        }
        return (await body(response)) ?? "";
      }

      const corner = cornerOf(target.range);

      /** El tamaño de la cuadrícula de la hoja, pedido solo: lo primero de cada intento. */
      async function gridSize(): Promise<string> {
        const url = spreadsheetUrl(target.spreadsheet, "");
        url.searchParams.set("ranges", a1Of(target));
        url.searchParams.set("fields", `sheets(${SIZE_FIELDS})`);
        url.searchParams.set("prettyPrint", "false");
        const response = await authorized(url, ACCESS_SCOPE, signal);
        if (response.status < 200 || response.status > 299) {
          throw await failure(response, "the size of the sheet", signal);
        }
        return sheetOf((await body(response)) ?? "").size;
      }

      /**
       * Las celdas de unas filas (`from` adentro, `to` afuera) en los tramos de columnas pedidos:
       * el valor y el formato de cada una, en una sola respuesta. `null` si la respuesta no cabe
       * en el tope y hay que pedir menos filas.
       */
      async function cells(
        runs: readonly Run[],
        from: number,
        to: number,
      ): Promise<(SheetAnswer & { readonly bytes: number }) | null> {
        const url = spreadsheetUrl(target.spreadsheet, "");
        for (const run of runs) {
          url.searchParams.append(
            "ranges",
            rectangleOf(
              target.sheet,
              { row: corner.row + from, column: corner.column + run.from },
              to - from,
              run.to - run.from + 1,
            ),
          );
        }
        url.searchParams.set("fields", CELL_FIELDS);
        url.searchParams.set("prettyPrint", "false");
        const response = await authorized(url, ACCESS_SCOPE, signal);
        if (response.status < 200 || response.status > 299) {
          throw await failure(response, "the cells of the range", signal);
        }
        const before = used;
        const text = await body(response, true);
        return text === null ? null : { ...sheetOf(text), bytes: used - before };
      }

      /**
       * Compara las celdas de un trozo con la lectura de valores y anota sus formatos de fecha.
       * Devuelve la primera celda que no trae el valor que trajo la lectura (la planilla cambió), o
       * `null` si todas lo traen.
       */
      function matches(
        rows: readonly (readonly unknown[])[],
        runs: readonly Run[],
        from: number,
        to: number,
        blocks: Map<string, readonly unknown[]>,
        kinds: Kinds,
      ): Difference | null {
        if (blocks.size !== runs.length) {
          throw unavailable("The service did not answer the cells it was asked");
        }
        for (const run of runs) {
          const block = blocks.get(`${corner.row + from}:${corner.column + run.from}`);
          if (block === undefined) {
            throw unavailable("The service answered a block that is not the one it was asked");
          }
          const width = run.to - run.from + 1;
          if (block.length > to - from) {
            throw unavailable("The service answered more cells than it was asked");
          }
          for (let r = from; r < to; r += 1) {
            const row = block[r - from];
            if (row !== null && row !== undefined && typeof row !== "object") {
              throw unavailable("The service answered something that is not a grid");
            }
            const answered = (row as { values?: unknown } | null | undefined)?.values ?? [];
            if (!Array.isArray(answered)) {
              throw unavailable("The service answered something that is not a grid");
            }
            if (answered.length > width) {
              throw unavailable("The service answered more cells than it was asked");
            }
            const kindsOfRow: (DateKind | undefined)[] = kinds[r] ?? [];
            kinds[r] = kindsOfRow;
            for (let c = run.from; c <= run.to; c += 1) {
              const cell: unknown = answered[c - run.from];
              if (!sameValue(rows[r]?.[c], cell)) {
                return {
                  changed: "cell",
                  row: r + 1,
                  column: c + 1,
                  read: readKind(rows[r]?.[c]),
                  answered: answeredKind(cell),
                };
              }
              kindsOfRow[c] = kindOf(cell);
            }
          }
        }
        return null;
      }

      /**
       * Los formatos de fecha de la lectura, o en qué se notó que la planilla cambió mientras se
       * pedían.
       * Cada pedido trae el valor y el formato de sus celdas en una misma respuesta, y los valores
       * se comparan uno por uno con la lectura: un formato solo se usa con el valor que lo
       * acompañaba. Cada pedido trae además el tamaño de la cuadrícula, que tiene que ser el de
       * antes de leer los valores (`size`): una fila o una columna insertada o borrada lo cambia
       * aunque las celdas corridas sean idénticas a sus vecinas. Si una respuesta no cabe en el
       * tope, se piden menos filas.
       */
      async function formats(
        rows: readonly (readonly unknown[])[],
        size: string,
      ): Promise<Kinds | Difference> {
        let width = 1;
        for (const row of rows) if (row.length > width) width = row.length;
        // Lo más que mide un rango de esta lectura en la dirección del pedido.
        const longest = rectangleOf(target.sheet, corner, rows.length, width);
        const runs = numericRuns(rows, encodeURIComponent(longest).length + "&ranges=".length);
        const kinds: Kinds = [];
        // El primer trozo se calcula por lo más que puede pesar cada fila; los siguientes, por lo
        // que pesaron de verdad las filas del anterior.
        let chunk = 0;
        for (let bytes = 0; chunk < rows.length; chunk += 1) {
          bytes += heaviestRow(rows[chunk] ?? [], runs);
          if (chunk > 0 && bytes > CELLS_TARGET_BYTES) break;
        }
        for (let from = 0; from < rows.length; ) {
          const to = Math.min(rows.length, from + Math.max(1, chunk));
          const answer = await cells(runs, from, to);
          if (answer === null) {
            // No cupo en el tope de una respuesta: la mitad de las filas. Una sola fila que no
            // cabe no se puede partir más.
            if (to - from <= 1) {
              throw new SourceError("limit_exceeded", "The answer is bigger than the limit", {
                sourceMessage: `the cells of one row went over ${MAX_RESPONSE_BYTES} bytes`,
              });
            }
            chunk = Math.floor((to - from) / 2);
            continue;
          }
          if (answer.size !== size) return { changed: "size" };
          const difference = matches(rows, runs, from, to, answer.blocks, kinds);
          if (difference !== null) return difference;
          chunk = Math.floor(((to - from) * CELLS_TARGET_BYTES) / Math.max(1, answer.bytes));
          from = to;
        }
        return kinds;
      }

      for (let attempt = 1; attempt <= MAX_READ_ATTEMPTS; attempt += 1) {
        // El tamaño de la cuadrícula se pide antes que los valores: así ata también la lectura de
        // valores, y no solo los pedidos de celdas entre sí.
        const size = await gridSize();
        const rows = rowsOf(await values());
        // Sin ningún número no hay fecha posible: una fecha llega como número.
        if (!rows.some((row) => row.some((value) => typeof value === "number"))) {
          return gridOf(rows, [], used);
        }
        // Valores y celdas son pedidos distintos: si la planilla cambió entre ellos, alguna celda
        // ya no trae el valor de la lectura o la cuadrícula ya no mide lo mismo, y se lee todo de
        // nuevo.
        const kinds = await formats(rows, size);
        if (Array.isArray(kinds)) return gridOf(rows, kinds, used);
        // Qué difirió y dónde, nunca un valor: para saber qué pasó sin mirar la planilla.
        log?.warn("The spreadsheet changed while it was read", { attempt, ...kinds });
      }
      throw unavailable("The spreadsheet kept changing while it was read");
    },
  };
}

export const googleSheets: SheetsProvider = {
  id: GOOGLE_SHEETS_ID,
  fields: GOOGLE_SHEETS_FIELDS,
  spreadsheetOf,
  targetOf,
  open: createSession,
};
