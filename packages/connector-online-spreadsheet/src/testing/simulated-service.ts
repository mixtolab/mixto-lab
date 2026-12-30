/**
 * A fake spreadsheet provider, written from scratch following the public interface of Google's
 * spreadsheets API (v4), with made-up data: an HTTP server on a port asked from the system (never a
 * fixed one). It answers what the real interface answers in what the connector uses:
 *
 * - `POST /oauth2/token`: exchanges a signed request (JWT, RS256) for an access token. It checks
 *   the signature with the account's public key, who issues it (`iss`), whom it goes to (`aud`: this
 *   same address) and what permission it asks for (`scope`). A bad request answers 400 `invalid_grant`.
 * - `GET /v4/spreadsheets/{id}`: the spreadsheet data, trimmed to what `fields` asks
 *   (`properties` with the language and the zone, and the sheets, each with its title and the size of its
 *   grid, `gridProperties`). With `ranges` only the sheets those ranges touch come out
 *   ("limiting the range returns only the portions of the spreadsheet that intersect the
 *   requested ranges"). With `ranges` and a mask that asks for
 *   `sheets.data`, or with `includeGridData=true` (which with a mask is ignored), it delivers the cells of
 *   those ranges, one block per range: of each one, the type of its format
 *   (`effectiveFormat.numberFormat.type`, which is not written if the format is the default one) and
 *   its value (`effectiveValue`: `numberValue`, `stringValue`, `boolValue` or `errorValue`; a
 *   date is its serial number, and a cell without data does not bring it). `startRow` and `startColumn`
 *   are zero and are not written, as in the real interface.
 * - The responses of the spreadsheets API carry indentation and line breaks unless the request
 *   says `prettyPrint=false` (the common parameter of the discovery document, which by default
 *   is true).
 * - `GET /v4/spreadsheets/{id}/values/{range}`: the values of a range in A1 notation
 *   (`'Hoja'!A1:D10`, `A:D`, `3:20`, the whole sheet). It understands `majorDimension`,
 *   `valueRenderOption` (`FORMATTED_VALUE`, by default, delivers everything as text;
 *   `UNFORMATTED_VALUE` delivers numbers and booleans) and `dateTimeRenderOption` (`SERIAL_NUMBER`,
 *   by default, delivers the dates as number of days since December 30, 1899, with the
 *   time as a fraction and without zone; `FORMATTED_STRING`, as text in the cell's format, which
 *   without a pattern of its own depends on the spreadsheet's language). It omits
 *   the empty cells at the end of each row and the empty rows at the end, and renders the empty ones in the
 *   middle as `""`, like the real interface.
 *
 * Errors have the shape of those of the real interface:
 * `{ "error": { "code", "message", "status" } }` with 401 `UNAUTHENTICATED`, 403
 * `PERMISSION_DENIED`, 404 `NOT_FOUND`, 400 `INVALID_ARGUMENT` (a range that is not understood or a
 * sheet that does not exist) and 429 `RESOURCE_EXHAUSTED`.
 *
 * - `GET /drive/v3/files/{id}` and `GET /drive/v3/files`: the files API (Drive v3's), on the
 *   same server that in the real one lives apart. They deliver what `fields` asks (here
 *   `capabilities/canEdit` is used, and with `files` and `nextPageToken` to list with `pageSize` and
 *   `pageToken`) of the spreadsheets shared with the account: `canEdit` is true if the account
 *   is an editor of that spreadsheet and false if it is only a reader. It does not see those not shared with it.
 *   The list also brings those in the trash, unless the search (`q`) says
 *   `trashed=false`.
 *
 * Each API checks the token's permission, like the real one: the spreadsheets one accepts the full
 * read and write permissions of spreadsheets and of files, and the files one, those of files; a
 * token with another permission receives 403 `PERMISSION_DENIED`. A token that only has the
 * spreadsheet read permission does not see the files API, and one that only has that of the files'
 * data does not read values.
 *
 * Any method that is not `GET` on the API is rejected with 405 and counted as a write: the
 * connector should never cause any.
 *
 * It is a test helper: it lives in `src/testing/`, which rule 5 of `scripts/check-deps.mjs` lets
 * open a server on the machine itself, and which the connector code cannot import.
 */
import { createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { CommonValue } from "@mixto/connectors";
import type { FixtureTable } from "@mixto/connectors/conformance";

/** The type of a cell's format (`numberFormat.type` of the public interface). */
export type SimFormat =
  | "DATE"
  | "TIME"
  | "DATE_TIME"
  | "NUMBER"
  | "PERCENT"
  | "CURRENCY"
  | "SCIENTIFIC"
  | "TEXT";

/** The type of a formula error (`ErrorType` of the public interface) and how the cell shows it. */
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
 * What a cell can hold: text, number, yes or no, nothing, or a number with format. `{ date }`,
 * `{ datetime }` and `{ time }` are shortcuts for a date (`YYYY-MM-DD`), a date with clock time
 * (`YYYY-MM-DDTHH:mm:ss`) and a time (`HH:mm:ss`): the spreadsheet saves them as a serial number
 * with the format `DATE`, `DATE_TIME` and `TIME`. `{ serial, format }` is any number with its
 * format (a date with time in a `DATE` cell, a duration, a currency), and `pattern` is a pattern of
 * the cell's own (`yyyy-MM-dd`) instead of the one the language gives. `{ empty }` is an empty cell
 * that already has that format (a column formatted as date before filling it). `{ error, message }`
 * is a formula that gives an error: the values read delivers it as text (`#DIV/0! (mensaje)`
 * without format, which is what the real spreadsheet showed in another change, and `#DIV/0!` with
 * format) and the cells request as `errorValue`.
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
  /** How long the service takes to answer a read of this sheet. */
  readonly delayMs?: number;
}

export interface SimSpreadsheet {
  readonly id: string;
  readonly sheets: SimSheet[];
  /** The spreadsheet's language (`es_ES`, `en_US`, `de_DE`): how a date is shown depends on it. */
  locale: string;
  /** Its time zone, in CLDR format. The serial numbers of the times are measured in it. */
  timeZone: string;
  /** The emails of the accounts it is shared with, as readers or as editors. */
  readonly sharedWith: Set<string>;
  /** The emails, among those, of the accounts that can edit it. The others only read. */
  readonly editors: Set<string>;
  /**
   * It is in the trash. It is still shared and still read; the files list brings it just the same,
   * unless the search asks for `trashed=false`.
   */
  trashed: boolean;
}

export interface SimAccount {
  readonly email: string;
  /** The JSON file of the key, as whoever creates the account downloads it. */
  readonly credentials: string;
}

export interface LoggedRequest {
  readonly method: string;
  /** The path with its parameters. */
  readonly target: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ServiceStats {
  requests: number;
  /** Access tokens delivered. */
  tokens: number;
  /** Values reads that were answered. */
  reads: number;
  /** Cells requests (their value and format) with `spreadsheets.get` that were answered. */
  gridReads: number;
  /** Write requests received (they are always rejected). */
  writes: number;
  /** Pages of the spreadsheet list the files API answered. */
  fileLists: number;
  /** The permissions the accepted signed requests asked for, one per token. */
  scopes: string[];
  /** Requests the service is still serving, without whoever asked having cut. */
  inFlight: number;
}

/**
 * How much, in bytes, the responses weighed as they went out: the values ones and the cells ones.
 */
export interface ResponseBytes {
  values: number;
  formats: number;
  /** What each cells response weighed, in the order they went out. */
  readonly cells: number[];
  /** What the responses that only brought the grid size of a sheet weighed. */
  sizes: number;
}

/** A response a test tells the service to give instead of the one it would give. */
export interface Intercepted {
  readonly status: number;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  /** Sends the headers and half of the body, and cuts the connection. */
  readonly cut?: boolean;
}

export interface SimulatedSheetsOptions {
  /** The tables of the conformance suite, loaded as sheets of a spreadsheet. */
  readonly tables?: readonly FixtureTable[];
  /** How long the `lenta` sheet takes. */
  readonly slowMs?: number;
}

export interface SimulatedSheets {
  /** `http://127.0.0.1:<port>`. */
  readonly origin: string;
  /** The API address (`apiUrl` of the connection). */
  readonly apiUrl: string;
  /**
   * The address where the signed request is exchanged for a token (`tokenUrl` of the connection).
   */
  readonly tokenUrl: string;
  /** The address of the files API (`driveUrl` of the connection). */
  readonly filesUrl: string;
  /**
   * An account with the suite spreadsheet shared as reader, one with nothing shared, one whose
   * request the service rejects and one that has nothing shared yet: for it to edit a spreadsheet
   * it has to be shared with it as editor with `addSpreadsheet`.
   */
  readonly accounts: {
    readonly reader: SimAccount;
    readonly nobody: SimAccount;
    readonly stranger: SimAccount;
    readonly editor: SimAccount;
  };
  /** The suite spreadsheet, shared with `reader`. */
  readonly suite: SimSpreadsheet;
  readonly stats: ServiceStats;
  readonly responseBytes: ResponseBytes;
  readonly log: LoggedRequest[];
  /** What a values read of that sheet would answer, without going through the network. */
  peek(
    spreadsheet: string,
    sheet: string,
    render: { readonly valueRender?: string; readonly dateRender?: string },
  ): unknown[][];
  /**
   * Adds a spreadsheet shared with the accounts said, as readers, and with those of `editors`, as
   * editors.
   */
  addSpreadsheet(
    sheets: readonly SimSheet[],
    sharedWith: readonly SimAccount[],
    editors?: readonly SimAccount[],
    properties?: { readonly locale?: string; readonly timeZone?: string },
  ): SimSpreadsheet;
  /**
   * The permissions the exchange of the signed request for a token rejects (`unauthorized_client`).
   */
  readonly deniedScopes: Set<string>;
  /** While false, the files API answers that it is not enabled in the project. */
  filesApiEnabled: boolean;
  /** How long the files API takes to answer. With `Infinity`, it never answers. */
  filesDelayMs: number;
  /**
   * Called just before answering a read: `values` (of values) or `grid` (of formats). It is the way
   * for the spreadsheet to change in the middle of a load without depending on a clock.
   */
  beforeRead: ((kind: "values" | "grid") => void) | null;
  /** A response given instead of the real one, while the function does not return `undefined`. */
  intercept:
    | ((request: {
        method: string;
        path: string;
        /** The request parameters, to force the response of only one of several to the same path. */
        query: URLSearchParams;
      }) => Intercepted | undefined)
    | null;
  close(): Promise<void>;
}

export const SIM_SLOW_SHEET = "lenta";

/** The file type of a spreadsheet in the files API. */
const SPREADSHEET_TYPE = "application/vnd.google-apps.spreadsheet";

// ── The accounts ───────────────────────────────────────────────────────────────────────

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

// ── A1 notation ────────────────────────────────────────────────────────────────────────

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

interface Area {
  readonly rows: [number, number | null];
  readonly columns: [number, number | null];
}

/** A range without the sheet (`A1:D10`, `A:D`, `3:20`, `B2`), or `null` if not understood. */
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

/** `'Hoja'!A1:D10`, `'It''s'`, `Hoja!A:D`. `null` if not understood. */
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

// ── Values ─────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const EPOCH_MS = Date.parse("1899-12-30T00:00:00Z");

/** A number with its format: what the spreadsheet saves of a date and of a formatted number. */
interface Serial {
  readonly serial: number;
  readonly format: SimFormat;
  readonly pattern?: string;
}

/**
 * The cell as a number with format, or `null` if it is text, yes or no, a number without format or
 * empty.
 */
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

/** The type of the cell's format, or `undefined` if it has the default one. */
function formatOf(cell: SimCell): { format: SimFormat; pattern?: string } | undefined {
  if (cell !== null && typeof cell === "object" && "empty" in cell) return { format: cell.empty };
  const number = serialOf(cell);
  // A number with `NUMBER` format and without a pattern has the default one: it is not written.
  if (number === null || (number.format === "NUMBER" && number.pattern === undefined)) {
    return undefined;
  }
  return {
    format: number.format,
    ...(number.pattern === undefined ? {} : { pattern: number.pattern }),
  };
}

/**
 * The size of a sheet's grid (`GridProperties` of the public interface: "the number of rows in the
 * grid" and that of columns). The simulator does not keep empty rows after the last one or columns
 * after the widest one: its grid measures what its rows do. Inserting or deleting a row or a column
 * changes it, as in the real spreadsheet; changing a cell does not.
 */
function gridSizeOf(sheet: SimSheet): { rowCount: number; columnCount: number } {
  let columns = 1;
  for (const row of sheet.rows) if (row.length > columns) columns = row.length;
  return { rowCount: Math.max(1, sheet.rows.length), columnCount: columns };
}

/**
 * The cell value as the cells request delivers it (`ExtendedValue` of the public interface): a
 * number (a date is its serial number), a text, a yes or no or an error. Without any field, the
 * cell has no data: it is not written.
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

/**
 * With which pattern each date format is shown in a language, if the cell does not bring its own.
 */
const LOCALE_PATTERNS: Readonly<Record<string, { date: string; time: string; dateTime: string }>> =
  {
    // The real spreadsheet showed 04/03/2031 in es_ES; en_US, as in the public documentation
    // (`9/26/2008`, `3:59:00 PM`, `9/26/08 15:59:00`); de_DE, like that region's language.
    es_ES: { date: "dd/MM/yyyy", time: "H:mm:ss", dateTime: "dd/MM/yyyy H:mm:ss" },
    en_US: { date: "M/d/yyyy", time: "h:mm:ss a", dateTime: "M/d/yy HH:mm:ss" },
    de_DE: { date: "dd.MM.yyyy", time: "HH:mm:ss", dateTime: "dd.MM.yyyy HH:mm:ss" },
  };

/** The text of a date or a time with a pattern of the public interface (`dd/MM/yyyy H:mm:ss`). */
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

/** How the spreadsheet shows a number with format, according to its language. */
function shown(value: Serial, locale: string): string {
  const patterns = LOCALE_PATTERNS[locale] ?? LOCALE_PATTERNS.en_US;
  if (patterns === undefined) return String(value.serial);
  switch (value.format) {
    case "DATE":
      return show(value.serial, value.pattern ?? patterns.date);
    case "DATE_TIME":
      return show(value.serial, value.pattern ?? patterns.dateTime);
    case "TIME": {
      // A duration (of a day or more, or negative) is shown in elapsed hours.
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
      // `dateTimeRenderOption` does not count with already formatted values, which are always text.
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

/** The rows of a range, with the empty cells at the end of each row and the empty rows omitted. */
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
    // The empty at the end is not delivered.
    let end = cells.length;
    while (end > 0 && isBlank(cells[end - 1])) end -= 1;
    out.push(cells.slice(0, end).map((cell) => render(cell, valueRender, dateRender, locale)));
  }
  while (out.length > 0 && out[out.length - 1]?.length === 0) out.pop();
  return out;
}

/** A table of the suite, as a sheet: the header and one row per record. */
function sheetOf(table: FixtureTable): SimSheet {
  const cellOf = (type: string, value: CommonValue): SimCell => {
    if (value === null) return null;
    if (type === "date" && typeof value === "string") return { date: value };
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    // A document: a spreadsheet saves it as text.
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

// ── The service ────────────────────────────────────────────────────────────────────────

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

/**
 * The spreadsheets API answers with indentation and line breaks unless `prettyPrint=false` is asked.
 */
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
    // An infinite deadline never answers: one only leaves when whoever asked cuts.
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

/** The only read-only permission the service recognizes: what the connector must ask. */
export const SIM_READ_ONLY_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

/** The second read-only permission: the files' data, not their content. */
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

/** With which permissions the spreadsheets API answers, and with which the files one. */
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
 * What `fields` asks, in the provider's notation: names separated by comma, paths with `/` and
 * subfields in parentheses (`nextPageToken,files(capabilities/canEdit)`). It delivers only that.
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
  // Same email as the reader, another key: the service rejects its signature.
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
      // Whoever edits also sees it.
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
    // A permission the project does not grant: the exchange is rejected, as when it was not
    // authorized.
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
   * The request's token, if it serves for this API: if not, it answers 401 (no token or expired) or
   * 403 (the token has none of the permissions this API accepts) and delivers `undefined`.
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

  /** `GET /v4/spreadsheets/{id}`: the spreadsheet, and the cells of the asked ranges if asked. */
  const answerSpreadsheet = (response: ServerResponse, url: URL, spreadsheet: SimSpreadsheet) => {
    const fields = url.searchParams.get("fields");
    // With a mask, `includeGridData` is ignored: the cells come out only if the mask asks for them.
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
              // Neither the default format nor the value of a cell without data is written.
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
        // What is zero is not written.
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
      // With `ranges` only what touches the asked ranges comes out: the other sheets do not come.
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

  /**
   * The files API: what is seen of the spreadsheets shared with the account, and whether it can edit them.
   */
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
      // The real API does not tell a spreadsheet that does not exist from one that was not shared.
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
    // Like the real one: without `trashed` in the search, the list also brings what is in the
    // trash.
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
    // Port 0: the system picks it, and it does not clash with the fixed ports of other
    // walkthroughs.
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
        // The connections the connector leaves open (keep-alive) do not let it close on its own.
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
  return service;
}
