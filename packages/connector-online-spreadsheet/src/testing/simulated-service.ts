/**
 * Un proveedor de planillas de mentira, escrito de cero según la interfaz pública de la API de
 * planillas de Google (v4), con datos inventados: un servidor HTTP en un puerto que pide el
 * sistema (nunca uno fijo). Responde lo que responde la interfaz de verdad en lo que el conector
 * usa:
 *
 * - `POST /oauth2/token`: cambia un pedido firmado (JWT, RS256) por una ficha de acceso. Revisa
 *   la firma con la llave pública de la cuenta, quién lo emite (`iss`), a quién va (`aud`: esta
 *   misma dirección) y qué permiso pide (`scope`). Un pedido malo responde 400 `invalid_grant`.
 * - `GET /v4/spreadsheets/{id}`: los datos de la planilla, recortados a lo que pida `fields`
 *   (`properties` con el idioma y la zona, y las hojas, cada una con su título y el tamaño de su
 *   cuadrícula, `gridProperties`). Con `ranges` salen solo las hojas que tocan esos rangos
 *   ("limiting the range returns only the portions of the spreadsheet that intersect the
 *   requested ranges"). Con `ranges` y una máscara que pida
 *   `sheets.data`, o con `includeGridData=true` (que con máscara se ignora), entrega las celdas de
 *   esos rangos, un bloque por rango: de cada una, el tipo de su formato
 *   (`effectiveFormat.numberFormat.type`, que no se escribe si el formato es el de por defecto) y
 *   su valor (`effectiveValue`: `numberValue`, `stringValue`, `boolValue` o `errorValue`; una
 *   fecha es su número de serie, y una celda sin dato no lo trae). `startRow` y `startColumn`
 *   valen cero y no se escriben, como en la interfaz de verdad.
 * - Las respuestas de la API de planillas llevan sangría y saltos de línea salvo que el pedido
 *   diga `prettyPrint=false` (el parámetro común del documento de descubrimiento, que por defecto
 *   es verdadero).
 * - `GET /v4/spreadsheets/{id}/values/{rango}`: los valores de un rango en notación A1
 *   (`'Hoja'!A1:D10`, `A:D`, `3:20`, la hoja entera). Entiende `majorDimension`,
 *   `valueRenderOption` (`FORMATTED_VALUE`, por defecto, entrega todo como texto;
 *   `UNFORMATTED_VALUE` entrega números y booleanos) y `dateTimeRenderOption` (`SERIAL_NUMBER`,
 *   por defecto, entrega las fechas como número de días desde el 30 de diciembre de 1899, con la
 *   hora como fracción y sin zona; `FORMATTED_STRING`, como texto en el formato de la celda, que
 *   sin patrón propio depende del idioma de la planilla). Omite
 *   las celdas vacías del final de cada fila y las filas vacías del final, y rinde las vacías del
 *   medio como `""`, como la interfaz de verdad.
 *
 * Los errores llevan la forma de los de la interfaz de verdad: `{ "error": { "code", "message",
 * "status" } }` con 401 `UNAUTHENTICATED`, 403 `PERMISSION_DENIED`, 404 `NOT_FOUND`, 400
 * `INVALID_ARGUMENT` (un rango que no se entiende o una hoja que no existe) y 429
 * `RESOURCE_EXHAUSTED`.
 *
 * - `GET /drive/v3/files/{id}` y `GET /drive/v3/files`: la API de archivos (la de Drive v3), en el
 *   mismo servidor que en la de verdad vive aparte. Entregan lo que pide `fields` (aquí se usa
 *   `capabilities/canEdit`, y con `files` y `nextPageToken` para listar con `pageSize` y
 *   `pageToken`) de las planillas compartidas con la cuenta: `canEdit` es verdadero si la cuenta
 *   es editora de esa planilla y falso si solo es lectora. No ve las que no se le compartieron.
 *   La lista trae también las que están en la papelera, salvo que la búsqueda (`q`) diga
 *   `trashed=false`.
 *
 * Cada API revisa el permiso de la ficha, como la de verdad: la de planillas acepta los permisos
 * de planillas y de archivos de lectura y escritura completos, y la de archivos, los de archivos;
 * una ficha con otro permiso recibe 403 `PERMISSION_DENIED`. Una ficha que solo tiene el permiso de
 * lectura de planillas no ve la API de archivos, y una que solo tiene el de los datos de los
 * archivos no lee valores.
 *
 * Cualquier método que no sea `GET` en la API se rechaza con 405 y se cuenta como una escritura:
 * el conector nunca debería provocar ninguna.
 *
 * Es una ayuda de prueba: vive en `src/testing/`, que la regla 5 de `scripts/check-deps.mjs` deja
 * abrir un servidor en la propia máquina, y que el código del conector no puede importar.
 */
import { createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { CommonValue } from "@mixto/connectors";
import type { FixtureTable } from "@mixto/connectors/conformance";

/** El tipo del formato de una celda (`numberFormat.type` de la interfaz pública). */
export type SimFormat =
  | "DATE"
  | "TIME"
  | "DATE_TIME"
  | "NUMBER"
  | "PERCENT"
  | "CURRENCY"
  | "SCIENTIFIC"
  | "TEXT";

/** El tipo de un error de fórmula (`ErrorType` de la interfaz pública) y cómo lo muestra la celda. */
export type SimError = "DIVIDE_BY_ZERO" | "N_A" | "REF" | "VALUE" | "NAME" | "NUM";

const ERROR_SHOWN: Readonly<Record<SimError, string>> = {
  DIVIDE_BY_ZERO: "#DIV/0!",
  N_A: "#N/A",
  REF: "#REF!",
  VALUE: "#VALUE!",
  NAME: "#NAME?",
  NUM: "#NUM!",
};

/**
 * Lo que puede guardar una celda: texto, número, sí o no, nada, o un número con formato.
 * `{ date }`, `{ datetime }` y `{ time }` son atajos de una fecha (`AAAA-MM-DD`), una fecha con
 * hora de reloj (`AAAA-MM-DDTHH:mm:ss`) y una hora (`HH:mm:ss`): la planilla las guarda como
 * número de serie con el formato `DATE`, `DATE_TIME` y `TIME`. `{ serial, format }` es cualquier
 * número con su formato (una fecha con hora en una celda `DATE`, una duración, una moneda), y
 * `pattern` es un patrón propio de la celda (`yyyy-MM-dd`) en vez del que da el idioma.
 * `{ empty }` es una celda vacía que ya tiene ese formato (una columna formateada de fecha antes de
 * llenarla). `{ error, message }` es una fórmula que da error: la lectura de valores la entrega
 * como texto (`#DIV/0! (mensaje)` sin formato, que es lo que mostró la planilla de verdad en otro
 * cambio, y `#DIV/0!` con formato) y el pedido de celdas como `errorValue`.
 */
export type SimCell =
  | string
  | number
  | boolean
  | null
  | { readonly date: string }
  | { readonly datetime: string }
  | { readonly time: string }
  | { readonly serial: number; readonly format: SimFormat; readonly pattern?: string }
  | { readonly empty: SimFormat }
  | { readonly error: SimError; readonly message: string };

export interface SimSheet {
  readonly name: string;
  rows: SimCell[][];
  /** Cuánto tarda el servicio en responder una lectura de esta hoja. */
  readonly delayMs?: number;
}

export interface SimSpreadsheet {
  readonly id: string;
  readonly sheets: SimSheet[];
  /** El idioma de la planilla (`es_ES`, `en_US`, `de_DE`): de él depende cómo se muestra una fecha. */
  locale: string;
  /** Su zona horaria, en formato CLDR. Los números de serie de las horas se miden en ella. */
  timeZone: string;
  /** Los correos de las cuentas con las que está compartida, como lectoras o como editoras. */
  readonly sharedWith: Set<string>;
  /** Los correos, entre esos, de las cuentas que pueden editarla. Las demás solo leen. */
  readonly editors: Set<string>;
  /**
   * Está en la papelera. Sigue compartida y se sigue leyendo; la lista de archivos la trae igual,
   * salvo que la búsqueda pida `trashed=false`.
   */
  trashed: boolean;
}

export interface SimAccount {
  readonly email: string;
  /** El archivo JSON de la llave, como lo descarga quien crea la cuenta. */
  readonly credentials: string;
}

export interface LoggedRequest {
  readonly method: string;
  /** La ruta con sus parámetros. */
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ServiceStats {
  requests: number;
  /** Fichas de acceso entregadas. */
  tokens: number;
  /** Lecturas de valores que se respondieron. */
  reads: number;
  /** Pedidos de celdas (su valor y su formato) con `spreadsheets.get` que se respondieron. */
  gridReads: number;
  /** Peticiones de escritura recibidas (siempre se rechazan). */
  writes: number;
  /** Páginas de la lista de planillas que la API de archivos respondió. */
  fileLists: number;
  /** Los permisos que pidieron los pedidos firmados que se aceptaron, uno por cada ficha. */
  scopes: string[];
  /** Peticiones que el servicio sigue atendiendo, sin que quien pidió haya cortado. */
  inFlight: number;
}

/** Cuánto pesaron, en bytes, las respuestas tal como salieron: las de valores y las de celdas. */
export interface ResponseBytes {
  values: number;
  formats: number;
  /** Lo que pesó cada respuesta de celdas, en el orden en que salieron. */
  readonly cells: number[];
  /** Lo que pesaron las respuestas que solo traían el tamaño de la cuadrícula de una hoja. */
  sizes: number;
}

/** Una respuesta que una prueba le manda dar al servicio en lugar de la que daría. */
export interface Intercepted {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  /** Manda las cabeceras y la mitad del cuerpo, y corta la conexión. */
  readonly cut?: boolean;
}

export interface SimulatedSheetsOptions {
  /** Las tablas de la suite de conformidad, cargadas como hojas de una planilla. */
  readonly tables?: readonly FixtureTable[];
  /** Cuánto tarda la hoja `lenta`. */
  readonly slowMs?: number;
}

export interface SimulatedSheets {
  /** `http://127.0.0.1:<puerto>`. */
  readonly origin: string;
  /** La dirección de la API (`apiUrl` de la conexión). */
  readonly apiUrl: string;
  /** La dirección donde se cambia el pedido firmado por una ficha (`tokenUrl` de la conexión). */
  readonly tokenUrl: string;
  /** La dirección de la API de archivos (`driveUrl` de la conexión). */
  readonly filesUrl: string;
  /**
   * Una cuenta con la planilla de la suite compartida como lectora, una sin nada compartido, una
   * cuyo pedido el servicio rechaza y una que no tiene nada compartido todavía: para que edite
   * una planilla hay que compartírsela como editora con `addSpreadsheet`.
   */
  readonly accounts: {
    readonly reader: SimAccount;
    readonly nobody: SimAccount;
    readonly stranger: SimAccount;
    readonly editor: SimAccount;
  };
  /** La planilla de la suite, compartida con `reader`. */
  readonly suite: SimSpreadsheet;
  readonly stats: ServiceStats;
  readonly responseBytes: ResponseBytes;
  readonly log: LoggedRequest[];
  /** Lo que respondería una lectura de valores de esa hoja, sin pasar por la red. */
  peek(
    spreadsheet: string,
    sheet: string,
    render: { readonly valueRender?: string; readonly dateRender?: string },
  ): unknown[][];
  /**
   * Suma una planilla compartida con las cuentas que se digan, como lectoras, y con las de
   * `editors`, como editoras.
   */
  addSpreadsheet(
    sheets: readonly SimSheet[],
    sharedWith: readonly SimAccount[],
    editors?: readonly SimAccount[],
    properties?: { readonly locale?: string; readonly timeZone?: string },
  ): SimSpreadsheet;
  /** Los permisos que el cambio del pedido firmado por una ficha rechaza (`unauthorized_client`). */
  readonly deniedScopes: Set<string>;
  /** Mientras sea falso, la API de archivos responde que no está habilitada en el proyecto. */
  filesApiEnabled: boolean;
  /** Cuánto tarda la API de archivos en responder. Con `Infinity`, no responde nunca. */
  filesDelayMs: number;
  /**
   * Se llama justo antes de responder una lectura: `values` (de valores) o `grid` (de formatos).
   * Es la forma de que la planilla cambie en medio de una carga sin depender de un reloj.
   */
  beforeRead: ((kind: "values" | "grid") => void) | null;
  /** Una respuesta que se da en lugar de la de verdad, mientras la función no devuelva `undefined`. */
  intercept:
    | ((request: {
        method: string;
        path: string;
        /** Los parámetros del pedido, para forzar la respuesta de uno solo de varios a la misma ruta. */
        query: URLSearchParams;
      }) => Intercepted | undefined)
    | null;
  close(): Promise<void>;
}

export const SIM_SLOW_SHEET = "lenta";

/** El tipo de archivo de una planilla en la API de archivos. */
const SPREADSHEET_TYPE = "application/vnd.google-apps.spreadsheet";

// ── Las cuentas ────────────────────────────────────────────────────────────────────────

interface AccountRecord {
  readonly account: SimAccount;
  readonly publicKey: string;
}

function newAccount(email: string): AccountRecord {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    account: {
      email,
      credentials: JSON.stringify({
        type: "service_account",
        project_id: "proyecto-inventado",
        private_key_id: randomBytes(8).toString("hex"),
        private_key: privateKey,
        client_email: email,
      }),
    },
    publicKey,
  };
}

// ── Notación A1 ────────────────────────────────────────────────────────────────────────

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

interface Area {
  readonly rows: [number, number | null];
  readonly columns: [number, number | null];
}

/** Un rango sin la hoja (`A1:D10`, `A:D`, `3:20`, `B2`), o `null` si no se entiende. */
function areaOf(text: string): Area | null {
  const cell = /^([A-Za-z]{1,3})([0-9]*)$/;
  const parts = text.split(":");
  if (parts.length === 1) {
    const only = cell.exec(parts[0] ?? "");
    if (only?.[1] === undefined || only[2] === undefined || only[2] === "") return null;
    const at = Number(only[2]) - 1;
    const column = columnIndex(only[1]);
    return { rows: [at, at], columns: [column, column] };
  }
  if (parts.length !== 2) return null;
  const [from = "", to = ""] = parts;
  if (/^[0-9]+$/.test(from) && /^[0-9]+$/.test(to)) {
    return { rows: [Number(from) - 1, Number(to) - 1], columns: [0, null] };
  }
  const start = cell.exec(from);
  const end = cell.exec(to);
  if (start?.[1] === undefined || end?.[1] === undefined) return null;
  return {
    rows: [
      start[2] === "" || start[2] === undefined ? 0 : Number(start[2]) - 1,
      end[2] === "" || end[2] === undefined ? null : Number(end[2]) - 1,
    ],
    columns: [columnIndex(start[1]), columnIndex(end[1])],
  };
}

interface Reference {
  readonly sheet: string;
  readonly area: Area | null;
}

/** `'Hoja'!A1:D10`, `'It''s'`, `Hoja!A:D`. `null` si no se entiende. */
function referenceOf(text: string): Reference | null {
  let sheet = "";
  let rest = text;
  if (text.startsWith("'")) {
    let at = 1;
    for (;;) {
      const close = text.indexOf("'", at);
      if (close === -1) return null;
      if (text[close + 1] === "'") {
        sheet += text.slice(at, close + 1);
        at = close + 2;
        continue;
      }
      sheet += text.slice(at, close);
      rest = text.slice(close + 1);
      break;
    }
    if (rest !== "" && !rest.startsWith("!")) return null;
    rest = rest.slice(1);
  } else {
    const bang = text.indexOf("!");
    sheet = bang === -1 ? text : text.slice(0, bang);
    rest = bang === -1 ? "" : text.slice(bang + 1);
  }
  if (sheet === "") return null;
  if (rest === "") return { sheet, area: null };
  const area = areaOf(rest);
  return area === null ? null : { sheet, area };
}

// ── Valores ────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const EPOCH_MS = Date.parse("1899-12-30T00:00:00Z");

/** Un número con su formato: lo que la planilla guarda de una fecha y de un número formateado. */
interface Serial {
  readonly serial: number;
  readonly format: SimFormat;
  readonly pattern?: string;
}

/** La celda como número con formato, o `null` si es texto, sí o no, un número sin formato o vacía. */
function serialOf(cell: SimCell): Serial | null {
  if (cell === null || typeof cell !== "object" || "empty" in cell || "error" in cell) return null;
  if ("serial" in cell) {
    return {
      serial: cell.serial,
      format: cell.format,
      ...(cell.pattern === undefined ? {} : { pattern: cell.pattern }),
    };
  }
  const wall = (text: string) => (Date.parse(`${text}Z`) - EPOCH_MS) / DAY_MS;
  if ("date" in cell) return { serial: wall(cell.date), format: "DATE" };
  if ("datetime" in cell) return { serial: wall(cell.datetime), format: "DATE_TIME" };
  return { serial: wall(`1899-12-30T${cell.time}`), format: "TIME" };
}

/** El tipo del formato de la celda, o `undefined` si tiene el de por defecto. */
function formatOf(cell: SimCell): { format: SimFormat; pattern?: string } | undefined {
  if (cell !== null && typeof cell === "object" && "empty" in cell) return { format: cell.empty };
  const number = serialOf(cell);
  // Un número con formato `NUMBER` y sin patrón tiene el de por defecto: no se escribe.
  if (number === null || (number.format === "NUMBER" && number.pattern === undefined)) {
    return undefined;
  }
  return {
    format: number.format,
    ...(number.pattern === undefined ? {} : { pattern: number.pattern }),
  };
}

/**
 * El tamaño de la cuadrícula de una hoja (`GridProperties` de la interfaz pública: "el número de
 * filas de la cuadrícula" y el de columnas). El simulador no guarda filas vacías después de la
 * última ni columnas después de la más ancha: su cuadrícula mide lo que sus filas. Insertar o
 * borrar una fila o una columna la cambia, como en la planilla de verdad; cambiar una celda, no.
 */
function gridSizeOf(sheet: SimSheet): { rowCount: number; columnCount: number } {
  let columns = 1;
  for (const row of sheet.rows) if (row.length > columns) columns = row.length;
  return { rowCount: Math.max(1, sheet.rows.length), columnCount: columns };
}

/**
 * El valor de la celda como lo entrega el pedido de celdas (`ExtendedValue` de la interfaz
 * pública): un número (una fecha es su número de serie), un texto, un sí o no o un error. Sin
 * ningún campo, la celda no tiene dato: no se escribe.
 */
function effectiveValueOf(cell: SimCell): Record<string, unknown> | undefined {
  if (cell === null) return undefined;
  if (typeof cell === "string") return { stringValue: cell };
  if (typeof cell === "number") return { numberValue: cell };
  if (typeof cell === "boolean") return { boolValue: cell };
  if ("empty" in cell) return undefined;
  if ("error" in cell) return { errorValue: { type: cell.error, message: cell.message } };
  const number = serialOf(cell);
  return number === null ? undefined : { numberValue: number.serial };
}

/** Con qué patrón se muestra cada formato de fecha en un idioma, si la celda no trae el suyo. */
const LOCALE_PATTERNS: Readonly<Record<string, { date: string; time: string; dateTime: string }>> =
  {
    // La planilla de verdad mostró 04/03/2031 en es_ES; en_US, como en la documentación
    // pública (`9/26/2008`, `3:59:00 PM`, `9/26/08 15:59:00`); de_DE, como el idioma de esa región.
    es_ES: { date: "dd/MM/yyyy", time: "H:mm:ss", dateTime: "dd/MM/yyyy H:mm:ss" },
    en_US: { date: "M/d/yyyy", time: "h:mm:ss a", dateTime: "M/d/yy HH:mm:ss" },
    de_DE: { date: "dd.MM.yyyy", time: "HH:mm:ss", dateTime: "dd.MM.yyyy HH:mm:ss" },
  };

/** El texto de una fecha o una hora con un patrón de la interfaz pública (`dd/MM/yyyy H:mm:ss`). */
function show(serial: number, pattern: string): string {
  const total = Math.round(serial * DAY_MS);
  const days = Math.floor(total / DAY_MS);
  const msOfDay = total - days * DAY_MS;
  const day = new Date(EPOCH_MS + days * DAY_MS);
  const hours = Math.floor(msOfDay / 3_600_000);
  const pad = (n: number, size = 2) => String(n).padStart(size, "0");
  const parts: Record<string, string> = {
    yyyy: pad(day.getUTCFullYear(), 4),
    yy: pad(day.getUTCFullYear() % 100),
    MM: pad(day.getUTCMonth() + 1),
    M: String(day.getUTCMonth() + 1),
    dd: pad(day.getUTCDate()),
    d: String(day.getUTCDate()),
    HH: pad(hours),
    H: String(hours),
    hh: pad(hours % 12 === 0 ? 12 : hours % 12),
    h: String(hours % 12 === 0 ? 12 : hours % 12),
    mm: pad(Math.floor((msOfDay % 3_600_000) / 60_000)),
    ss: pad(Math.floor((msOfDay % 60_000) / 1000)),
    a: hours < 12 ? "AM" : "PM",
  };
  return pattern.replace(/yyyy|yy|MM|M|dd|d|HH|H|hh|h|mm|ss|a/g, (token) => parts[token] ?? token);
}

/** Cómo muestra la planilla un número con formato, según su idioma. */
function shown(value: Serial, locale: string): string {
  const patterns = LOCALE_PATTERNS[locale] ?? LOCALE_PATTERNS.en_US;
  if (patterns === undefined) return String(value.serial);
  switch (value.format) {
    case "DATE":
      return show(value.serial, value.pattern ?? patterns.date);
    case "DATE_TIME":
      return show(value.serial, value.pattern ?? patterns.dateTime);
    case "TIME": {
      // Una duración (de un día o más, o negativa) se muestra en horas transcurridas.
      if (value.serial >= 0 && value.serial < 1)
        return show(value.serial, value.pattern ?? patterns.time);
      const total = Math.round(Math.abs(value.serial) * DAY_MS);
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${value.serial < 0 ? "-" : ""}${Math.floor(total / 3_600_000)}:${pad(Math.floor((total % 3_600_000) / 60_000))}:${pad(Math.floor((total % 60_000) / 1000))}`;
    }
    default:
      return String(value.serial);
  }
}

const IS_DATE_FORMAT = (format: SimFormat) =>
  format === "DATE" || format === "TIME" || format === "DATE_TIME";

function render(cell: SimCell, valueRender: string, dateRender: string, locale: string): unknown {
  if (cell === null || (typeof cell === "object" && "empty" in cell)) return "";
  const formatted = valueRender === "FORMATTED_VALUE";
  if (typeof cell === "object" && "error" in cell) {
    return formatted ? ERROR_SHOWN[cell.error] : `${ERROR_SHOWN[cell.error]} (${cell.message})`;
  }
  const number = serialOf(cell);
  if (number !== null) {
    if (IS_DATE_FORMAT(number.format)) {
      // `dateTimeRenderOption` no cuenta con los valores ya formateados, que siempre son texto.
      return formatted || dateRender === "FORMATTED_STRING" ? shown(number, locale) : number.serial;
    }
    return formatted ? shown(number, locale) : number.serial;
  }
  if (typeof cell === "number") return formatted ? String(cell) : cell;
  if (typeof cell === "boolean") return formatted ? (cell ? "TRUE" : "FALSE") : cell;
  return cell;
}

const isBlank = (cell: SimCell | undefined) =>
  cell === null || (typeof cell === "object" && "empty" in cell);

/** Las filas de un rango, con las celdas vacías del final de cada fila y las filas vacías omitidas. */
function valuesOf(
  sheet: SimSheet,
  area: Area | null,
  valueRender: string,
  dateRender: string,
  locale: string,
): unknown[][] {
  const firstRow = area?.rows[0] ?? 0;
  const lastRow = area?.rows[1] ?? sheet.rows.length - 1;
  const firstColumn = area?.columns[0] ?? 0;
  const out: unknown[][] = [];
  for (let at = firstRow; at <= Math.min(lastRow, sheet.rows.length - 1); at += 1) {
    const row = sheet.rows[at] ?? [];
    const lastColumn = area?.columns[1] ?? row.length - 1;
    const cells = row.slice(firstColumn, lastColumn + 1);
    // Lo vacío del final no se entrega.
    let end = cells.length;
    while (end > 0 && isBlank(cells[end - 1])) end -= 1;
    out.push(cells.slice(0, end).map((cell) => render(cell, valueRender, dateRender, locale)));
  }
  while (out.length > 0 && out[out.length - 1]?.length === 0) out.pop();
  return out;
}

/** Una tabla de la suite, como hoja: el encabezado y una fila por registro. */
function sheetOf(table: FixtureTable): SimSheet {
  const cellOf = (type: string, value: CommonValue): SimCell => {
    if (value === null) return null;
    if (type === "date" && typeof value === "string") return { date: value };
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    // Un documento: una planilla lo guarda como texto.
    return JSON.stringify(value);
  };
  return {
    name: table.name,
    rows: [
      table.columns.map((column) => column.name),
      ...table.rows.map((row) =>
        table.columns.map((column, index) => cellOf(column.type, row[index] ?? null)),
      ),
    ],
  };
}

// ── El servicio ────────────────────────────────────────────────────────────────────────

function send(
  response: ServerResponse,
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
  pretty = false,
): number {
  const text =
    body === undefined ? "" : pretty ? JSON.stringify(body, null, 2) : JSON.stringify(body);
  response.writeHead(status, {
    ...(text === "" ? {} : { "content-type": "application/json; charset=UTF-8" }),
    ...headers,
  });
  response.end(text);
  return Buffer.byteLength(text);
}

/** La API de planillas responde con sangría y saltos de línea salvo que se pida `prettyPrint=false`. */
const isPretty = (url: URL) => url.searchParams.get("prettyPrint") !== "false";

const STATUS_NAMES: Readonly<Record<number, string>> = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  429: "RESOURCE_EXHAUSTED",
};

function failure(response: ServerResponse, status: number, message: string): void {
  send(response, status, {
    error: { code: status, message, status: STATUS_NAMES[status] ?? "UNKNOWN" },
  });
}

function waitFor(ms: number, response: ServerResponse): Promise<boolean> {
  return new Promise((resolve) => {
    // Un plazo infinito no responde nunca: solo se sale cuando quien pidió corta.
    const timer = Number.isFinite(ms) ? setTimeout(() => resolve(true), ms) : undefined;
    response.once("close", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

async function readText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** El único permiso de solo lectura que reconoce el servicio: lo que debe pedir el conector. */
export const SIM_READ_ONLY_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

/** El segundo permiso de solo lectura: los datos de los archivos, no su contenido. */
export const SIM_FILES_READ_ONLY_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";

const SCOPES = new Set([
  SIM_READ_ONLY_SCOPE,
  SIM_FILES_READ_ONLY_SCOPE,
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.metadata",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive",
]);

/** Con cuáles permisos responde la API de planillas, y con cuáles la de archivos. */
const SHEETS_API_SCOPES = new Set([
  SIM_READ_ONLY_SCOPE,
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive",
]);
const FILES_API_SCOPES = new Set([
  SIM_FILES_READ_ONLY_SCOPE,
  "https://www.googleapis.com/auth/drive.metadata",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive",
]);

/**
 * Lo que pide `fields`, en la notación del proveedor: nombres separados por coma, rutas con `/` y
 * subcampos entre paréntesis (`nextPageToken,files(capabilities/canEdit)`). Entrega solo eso.
 */
function pick(value: unknown, fields: string): unknown {
  type Node = { whole: boolean; children: Map<string, Node> };
  const node = (): Node => ({ whole: false, children: new Map() });
  const root = node();
  const parse = (text: string, into: Node): void => {
    let depth = 0;
    let start = 0;
    const items: string[] = [];
    for (let at = 0; at <= text.length; at += 1) {
      const char = text[at];
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      else if ((char === "," && depth === 0) || at === text.length) {
        items.push(text.slice(start, at));
        start = at + 1;
      }
    }
    for (const item of items) {
      const open = item.indexOf("(");
      const path = (open === -1 ? item : item.slice(0, open)).split("/").filter((p) => p !== "");
      let at = into;
      for (const name of path) {
        let next = at.children.get(name);
        if (next === undefined) {
          next = node();
          at.children.set(name, next);
        }
        at = next;
      }
      if (open === -1) at.whole = true;
      else parse(item.slice(open + 1, item.lastIndexOf(")")), at);
    }
  };
  parse(fields, root);
  const apply = (data: unknown, at: Node): unknown => {
    if (at.whole || data === null || typeof data !== "object") return data;
    if (Array.isArray(data)) return data.map((one) => apply(one, at));
    const out: Record<string, unknown> = {};
    for (const [name, child] of at.children) {
      if (name in data) out[name] = apply((data as Record<string, unknown>)[name], child);
    }
    return out;
  };
  return apply(value, root);
}

export async function startSimulatedSheets(
  options: SimulatedSheetsOptions = {},
): Promise<SimulatedSheets> {
  const records = new Map<string, AccountRecord>();
  const addAccount = (record: AccountRecord): SimAccount => {
    records.set(record.account.email, record);
    return record.account;
  };
  const reader = addAccount(newAccount("lectora@proyecto-inventado.ejemplo.test"));
  const nobody = addAccount(newAccount("sin-acceso@proyecto-inventado.ejemplo.test"));
  // Mismo correo que la lectora, otra llave: el servicio rechaza su firma.
  const stranger = newAccount("lectora@proyecto-inventado.ejemplo.test").account;
  const editor = addAccount(newAccount("editora@proyecto-inventado.ejemplo.test"));

  const stats: ServiceStats = {
    requests: 0,
    tokens: 0,
    reads: 0,
    gridReads: 0,
    writes: 0,
    fileLists: 0,
    scopes: [],
    inFlight: 0,
  };
  const log: LoggedRequest[] = [];
  const responseBytes: ResponseBytes = { values: 0, formats: 0, cells: [], sizes: 0 };
  const deniedScopes = new Set<string>();
  const tokens = new Map<string, { email: string; scopes: Set<string>; expiresAt: number }>();
  const spreadsheets = new Map<string, SimSpreadsheet>();
  const idOf = () => randomBytes(33).toString("base64url");
  const addSpreadsheet = (
    sheets: readonly SimSheet[],
    sharedWith: readonly SimAccount[],
    editors: readonly SimAccount[] = [],
    properties: { readonly locale?: string; readonly timeZone?: string } = {},
  ) => {
    const created: SimSpreadsheet = {
      id: idOf(),
      locale: properties.locale ?? "es_ES",
      timeZone: properties.timeZone ?? "GMT-04:00",
      sheets: sheets.map((sheet) => ({ ...sheet, rows: sheet.rows.map((row) => [...row]) })),
      // Quien edita también la ve.
      sharedWith: new Set([...sharedWith, ...editors].map((account) => account.email)),
      editors: new Set(editors.map((account) => account.email)),
      trashed: false,
    };
    spreadsheets.set(created.id, created);
    return created;
  };
  const suite = addSpreadsheet(
    [
      ...(options.tables ?? []).map(sheetOf),
      {
        name: SIM_SLOW_SHEET,
        rows: [
          ["id", "etiqueta"],
          ...Array.from({ length: 100 }, (_, i) => [i + 1, `fila lenta ${i + 1}`]),
        ],
        delayMs: options.slowMs ?? 1500,
      },
    ],
    [reader],
  );

  let origin = "";
  const tokenUrl = () => `${origin}/oauth2/token`;

  const handleToken = async (request: IncomingMessage, response: ServerResponse) => {
    const form = new URLSearchParams(await readText(request));
    const bad = (error: string, description: string) =>
      send(response, 400, { error, error_description: description });
    if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      return bad("unsupported_grant_type", "Invalid grant_type");
    }
    const parts = (form.get("assertion") ?? "").split(".");
    if (parts.length !== 3) return bad("invalid_grant", "Invalid JWT: Wrong number of segments");
    const [head = "", payload = "", signature = ""] = parts;
    let header: { alg?: unknown };
    let claims: { iss?: unknown; aud?: unknown; scope?: unknown; exp?: unknown; iat?: unknown };
    try {
      header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as typeof header;
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as typeof claims;
    } catch {
      return bad("invalid_grant", "Invalid JWT: Token must be a short-lived token");
    }
    const record = typeof claims.iss === "string" ? records.get(claims.iss) : undefined;
    if (header.alg !== "RS256" || record === undefined) {
      return bad("invalid_grant", "Invalid JWT Signature.");
    }
    const valid = createVerify("RSA-SHA256")
      .update(`${head}.${payload}`)
      .verify(record.publicKey, Buffer.from(signature, "base64url"));
    if (!valid) return bad("invalid_grant", "Invalid JWT Signature.");
    const now = Date.now() / 1000;
    if (
      typeof claims.exp !== "number" ||
      typeof claims.iat !== "number" ||
      claims.exp <= now ||
      claims.iat > now + 60 ||
      claims.exp - claims.iat > 3600
    ) {
      return bad(
        "invalid_grant",
        "Invalid JWT: Token must be a short-lived token (60 minutes) and in a reasonable timeframe.",
      );
    }
    if (claims.aud !== tokenUrl()) return bad("invalid_grant", "Invalid JWT: audience");
    const scope = typeof claims.scope === "string" ? claims.scope : "";
    if (scope === "" || !scope.split(" ").every((one) => SCOPES.has(one))) {
      return bad("invalid_scope", "Invalid OAuth scope or ID token audience provided.");
    }
    // Un permiso que el proyecto no concede: el cambio se rechaza, como cuando no se autorizó.
    if (scope.split(" ").some((one) => deniedScopes.has(one))) {
      return bad(
        "unauthorized_client",
        "Client is unauthorized to retrieve access tokens using this method, or client not authorized for any of the scopes requested.",
      );
    }
    const token = `ya29.${randomBytes(24).toString("base64url")}`;
    tokens.set(token, {
      email: record.account.email,
      scopes: new Set(scope.split(" ")),
      expiresAt: Date.now() + 3_599_000,
    });
    stats.tokens += 1;
    stats.scopes.push(scope);
    send(response, 200, { access_token: token, expires_in: 3599, token_type: "Bearer" });
  };

  /**
   * La ficha de la petición, si sirve para esta API: si no, responde 401 (no hay ficha o venció) o
   * 403 (la ficha no tiene ninguno de los permisos que esta API acepta) y entrega `undefined`.
   */
  const grantOf = (
    request: IncomingMessage,
    response: ServerResponse,
    accepted: ReadonlySet<string>,
  ) => {
    const bearer = request.headers.authorization;
    const grant =
      typeof bearer === "string" && bearer.startsWith("Bearer ")
        ? tokens.get(bearer.slice(7))
        : undefined;
    if (grant === undefined || grant.expiresAt <= Date.now()) {
      failure(response, 401, "Request had invalid authentication credentials.");
      return undefined;
    }
    if (![...grant.scopes].some((scope) => accepted.has(scope))) {
      failure(response, 403, "Request had insufficient authentication scopes.");
      return undefined;
    }
    return grant;
  };

  /** `GET /v4/spreadsheets/{id}`: la planilla, y las celdas de los rangos pedidos si se piden. */
  const answerSpreadsheet = (response: ServerResponse, url: URL, spreadsheet: SimSpreadsheet) => {
    const fields = url.searchParams.get("fields");
    // Con una máscara, `includeGridData` se ignora: las celdas salen solo si la máscara las pide.
    const wantsGrid =
      fields === null
        ? url.searchParams.get("includeGridData") === "true"
        : /(?:^|[(/,])data\b/.test(fields);
    const ranges = url.searchParams.getAll("ranges");
    const references = ranges.map((text) => ({ text, reference: referenceOf(text) }));
    for (const one of references) {
      if (
        one.reference === null ||
        !spreadsheet.sheets.some((sheet) => sheet.name === one.reference?.sheet)
      ) {
        return failure(response, 400, `Unable to parse range: ${one.text}`);
      }
    }
    if (wantsGrid) {
      service.beforeRead?.("grid");
      stats.gridReads += 1;
    }
    const gridOf = (sheet: SimSheet) => {
      const asked =
        references.length === 0
          ? [null]
          : references.flatMap((one) =>
              one.reference?.sheet === sheet.name ? [one.reference.area] : [],
            );
      return asked.map((area) => {
        const firstRow = area?.rows[0] ?? 0;
        const lastRow = Math.min(area?.rows[1] ?? sheet.rows.length - 1, sheet.rows.length - 1);
        const firstColumn = area?.columns[0] ?? 0;
        const rowData = [];
        for (let at = firstRow; at <= lastRow; at += 1) {
          const row = sheet.rows[at] ?? [];
          const lastColumn = area?.columns[1] ?? row.length - 1;
          rowData.push({
            values: row.slice(firstColumn, lastColumn + 1).map((cell) => {
              const format = formatOf(cell);
              const value = effectiveValueOf(cell);
              // Ni el formato por defecto ni el valor de una celda sin dato se escriben.
              return {
                ...(value === undefined ? {} : { effectiveValue: value }),
                ...(format === undefined
                  ? {}
                  : {
                      effectiveFormat: {
                        numberFormat: {
                          type: format.format,
                          ...(format.pattern === undefined ? {} : { pattern: format.pattern }),
                        },
                      },
                    }),
              };
            }),
          });
        }
        // Lo que vale cero no se escribe.
        return {
          ...(firstRow === 0 ? {} : { startRow: firstRow }),
          ...(firstColumn === 0 ? {} : { startColumn: firstColumn }),
          rowData,
        };
      });
    };
    const body = {
      spreadsheetId: spreadsheet.id,
      properties: {
        title: "Planilla inventada",
        locale: spreadsheet.locale,
        timeZone: spreadsheet.timeZone,
      },
      // Con `ranges` solo sale lo que toca los rangos pedidos: las demás hojas no vienen.
      sheets: spreadsheet.sheets
        .filter(
          (sheet) =>
            references.length === 0 ||
            references.some((one) => one.reference?.sheet === sheet.name),
        )
        .map((sheet) => ({
          properties: { title: sheet.name, gridProperties: gridSizeOf(sheet) },
          ...(wantsGrid ? { data: gridOf(sheet) } : {}),
        })),
    };
    const answer = fields === null ? body : pick(body, fields);
    const sent = send(response, 200, answer, {}, isPretty(url));
    if (wantsGrid) {
      responseBytes.formats += sent;
      responseBytes.cells.push(sent);
    } else if (references.length > 0) {
      responseBytes.sizes += sent;
    }
  };

  const handleApi = async (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    method: string,
  ) => {
    if (method !== "GET") {
      stats.writes += 1;
      return failure(response, 405, "Only GET is allowed here");
    }
    const grant = grantOf(request, response, SHEETS_API_SCOPES);
    if (grant === undefined) return;
    const match = /^\/v4\/spreadsheets\/([^/]+)(?:\/values\/(.+))?$/.exec(url.pathname);
    if (match?.[1] === undefined) return failure(response, 404, "Requested entity was not found.");
    const spreadsheet = spreadsheets.get(match[1]);
    if (spreadsheet === undefined) return failure(response, 404, "Requested entity was not found.");
    if (!spreadsheet.sharedWith.has(grant.email)) {
      return failure(response, 403, "The caller does not have permission");
    }
    if (match[2] === undefined) return answerSpreadsheet(response, url, spreadsheet);
    const text = decodeURIComponent(match[2]);
    const reference = referenceOf(text);
    const sheet =
      reference === null
        ? undefined
        : spreadsheet.sheets.find((one) => one.name === reference.sheet);
    if (reference === null || sheet === undefined) {
      return failure(response, 400, `Unable to parse range: ${text}`);
    }
    if (url.searchParams.get("majorDimension") === "COLUMNS") {
      return failure(response, 400, "This simulator only answers by rows");
    }
    if (sheet.delayMs !== undefined && !(await waitFor(sheet.delayMs, response))) return;
    service.beforeRead?.("values");
    stats.reads += 1;
    const values = valuesOf(
      sheet,
      reference.area,
      url.searchParams.get("valueRenderOption") ?? "FORMATTED_VALUE",
      url.searchParams.get("dateTimeRenderOption") ?? "SERIAL_NUMBER",
      spreadsheet.locale,
    );
    const answer = {
      range: text,
      majorDimension: "ROWS",
      ...(values.length === 0 ? {} : { values }),
    };
    responseBytes.values += send(response, 200, answer, {}, isPretty(url));
  };

  /** La API de archivos: lo que se ve de las planillas compartidas con la cuenta, y si puede editarlas. */
  const handleFiles = async (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    method: string,
  ) => {
    if (method !== "GET") {
      stats.writes += 1;
      return failure(response, 405, "Only GET is allowed here");
    }
    if (service.filesDelayMs > 0 && !(await waitFor(service.filesDelayMs, response))) return;
    if (!service.filesApiEnabled) {
      return send(response, 403, {
        error: {
          code: 403,
          message:
            "Google Drive API has not been used in project proyecto-inventado before or it is disabled.",
          status: "PERMISSION_DENIED",
          errors: [{ reason: "accessNotConfigured" }],
        },
      });
    }
    const grant = grantOf(request, response, FILES_API_SCOPES);
    if (grant === undefined) return;
    const fields = url.searchParams.get("fields");
    const shown = (spreadsheet: SimSpreadsheet) => ({
      kind: "drive#file",
      id: spreadsheet.id,
      name: `Planilla inventada ${spreadsheet.id.slice(0, 6)}`,
      mimeType: SPREADSHEET_TYPE,
      capabilities: { canEdit: spreadsheet.editors.has(grant.email) },
    });
    const answer = (body: unknown) =>
      send(response, 200, fields === null ? body : pick(body, fields));
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (one?.[1] !== undefined) {
      const spreadsheet = spreadsheets.get(decodeURIComponent(one[1]));
      // La API de verdad no distingue una planilla que no existe de una que no se compartió.
      if (spreadsheet === undefined || !spreadsheet.sharedWith.has(grant.email)) {
        return failure(response, 404, "File not found.");
      }
      return answer(shown(spreadsheet));
    }
    if (url.pathname !== "/drive/v3/files") return failure(response, 404, "Not Found");
    const query = url.searchParams.get("q") ?? "";
    if (!query.includes(`mimeType='${SPREADSHEET_TYPE}'`)) {
      return failure(response, 400, "Invalid Value");
    }
    // Como la de verdad: sin `trashed` en la búsqueda, la lista trae también lo de la papelera.
    const trashed = /\btrashed\s*=\s*(true|false)\b/.exec(query)?.[1];
    const size = Number(url.searchParams.get("pageSize") ?? "100");
    if (!Number.isInteger(size) || size < 1 || size > 1000) {
      return failure(response, 400, "Invalid value for: pageSize");
    }
    const tokenText = url.searchParams.get("pageToken");
    const from = tokenText === null ? 0 : Number(Buffer.from(tokenText, "base64url").toString());
    if (!Number.isInteger(from) || from < 0) return failure(response, 400, "Invalid Value");
    const seen = [...spreadsheets.values()].filter(
      (sheet) =>
        sheet.sharedWith.has(grant.email) &&
        (trashed === undefined || sheet.trashed === (trashed === "true")),
    );
    const page = seen.slice(from, from + size);
    const next = from + size < seen.length ? String(from + size) : undefined;
    stats.fileLists += 1;
    return answer({
      kind: "drive#fileList",
      incompleteSearch: false,
      ...(next === undefined ? {} : { nextPageToken: Buffer.from(next).toString("base64url") }),
      files: page.map(shown),
    });
  };

  const server: Server = createServer((request, response) => {
    stats.requests += 1;
    stats.inFlight += 1;
    response.once("close", () => {
      stats.inFlight -= 1;
    });
    void (async () => {
      const url = new URL(request.url ?? "/", "http://simulado.invalid");
      const method = request.method ?? "GET";
      log.push({
        method,
        target: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.join(", ") : (value ?? ""),
          ]),
        ),
      });
      const forced = service.intercept?.({ method, path: url.pathname, query: url.searchParams });
      if (forced !== undefined) {
        if (forced.cut === true) {
          response.writeHead(forced.status, {
            "content-type": "application/json",
            "content-length": "100000",
          });
          response.write('{"values":[["a","b"],["c",');
          response.destroy();
          return;
        }
        return send(response, forced.status, forced.body, forced.headers);
      }
      if (url.pathname === "/oauth2/token" && method === "POST")
        return await handleToken(request, response);
      if (url.pathname.startsWith("/v4/")) return await handleApi(request, response, url, method);
      if (url.pathname.startsWith("/drive/v3/")) {
        return await handleFiles(request, response, url, method);
      }
      return failure(response, 404, "Requested entity was not found.");
    })().catch(() => {
      if (response.headersSent) response.destroy();
      else failure(response, 500, "Internal error encountered.");
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Puerto 0: lo elige el sistema, y no choca con los puertos fijos de otros recorridos.
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The simulated service did not get a port");
  }
  origin = `http://127.0.0.1:${address.port}`;

  const service: SimulatedSheets = {
    origin,
    apiUrl: origin,
    tokenUrl: tokenUrl(),
    filesUrl: origin,
    accounts: { reader, nobody, stranger, editor },
    suite,
    stats,
    responseBytes,
    log,
    peek(id, name, render) {
      const found = spreadsheets.get(id);
      const sheet = found?.sheets.find((one) => one.name === name);
      if (found === undefined || sheet === undefined) throw new Error("no such sheet");
      return valuesOf(
        sheet,
        null,
        render.valueRender ?? "FORMATTED_VALUE",
        render.dateRender ?? "SERIAL_NUMBER",
        found.locale,
      );
    },
    addSpreadsheet,
    deniedScopes,
    filesApiEnabled: true,
    filesDelayMs: 0,
    intercept: null,
    beforeRead: null,
    close() {
      return new Promise<void>((resolve) => {
        // Las conexiones que el conector deja abiertas (keep-alive) no dejan cerrar solas.
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
  return service;
}
