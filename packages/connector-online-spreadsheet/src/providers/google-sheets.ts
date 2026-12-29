/**
 * The Google Sheets adapter: the only thing in the connector that knows about that provider.
 *
 * How it identifies itself: with a service account. Its key signs a request (JWT, RS256) that the
 * provider exchanges for a short-lived access token. That account only sees the spreadsheets
 * someone shares with it: the person chooses which ones by giving it reader access, and the
 * connector cannot see any other. Reading the key and signing are those the warehouse connector
 * uses, from the shared package (`@mixto/source-kit/service-account`): it is the same credential.
 *
 * The permission requested is the read-only one for spreadsheets (`ACCESS_SCOPE`), the smallest
 * that lets values be read. With it, the provider rejects every write even if the account is an
 * editor of the spreadsheet.
 *
 * How it reads (ADR 0128): `spreadsheets.values.get` with the computed values, unformatted
 * (`UNFORMATTED_VALUE`), and dates and times as serial numbers (`SERIAL_NUMBER`: the days since 30
 * December 1899, without a zone, the same in any language). A number arrives as a number (without
 * currency symbols or thousands separators that depend on the spreadsheet language) and a yes or no
 * as a boolean. But a serial number is a number like any other: which cell is a date is said by its
 * format (`effectiveFormat.numberFormat.type`: `DATE`, `TIME`, `DATE_TIME`), and it is requested
 * with `spreadsheets.get`, with the same permission.
 *
 * Values and formats are two requests, and two requests are not a snapshot. That is why the cells
 * request brings, of each cell, its format **and its value** (`effectiveValue`) in the same
 * response, and each value is compared with that of the values read: a format is only used with the
 * value that came along with it. And since two identical rows cannot be told apart by their values,
 * each attempt first asks for the size of the sheet grid, and each cells request brings it again:
 * inserting or deleting a row or a column always changes it. If some cell differs or the size
 * changed, the spreadsheet changed in between and everything is read again, up to three times. A
 * sheet without any number asks for no cells (a date arrives as a number). Cells are requested only
 * of the columns that bring some number, without indentation (`prettyPrint=false`) and, if they do
 * not fit in the cap of one response, by chunks of rows. The provider omits the empty cells at the
 * end of each row and the empty rows at the end: the reader takes that into account.
 *
 * The connection test, and only it, also asks for a second permission, also read-only
 * (`FILES_SCOPE`: seeing the data of the files shared with the account, not their content), for a
 * single thing: seeing whether the account can edit some spreadsheet (`capabilities.canEdit` of the
 * files API). It goes with a separate token: the one the load, the preview and the refresh use
 * never carries that permission. That API is a different server from the spreadsheets one
 * (`driveUrl`).
 *
 * What never comes out: the key, the signed request and the access token. No error message repeats
 * a provider response, and of the spreadsheets the account sees in that check no name, identifier
 * or address is asked for or stored: only whether they can be edited.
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

/** Public address of the spreadsheets API. Used when the field is left empty. */
export const DEFAULT_API_URL = "https://sheets.googleapis.com";
/** Public address where the access token is requested. Used when the field is left empty. */
export const DEFAULT_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** The permission requested with the access token: reading spreadsheets, nothing more. */
export const ACCESS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
/**
 * The second permission, only for the connection test: seeing the data (not the content) of the
 * files shared with the account. It is read-only and the smallest that delivers
 * `capabilities.canEdit`.
 */
export const FILES_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";
/** Public address of the files API. Used when the field is left empty. */
export const DEFAULT_FILES_URL = "https://www.googleapis.com";
/** The file type of a spreadsheet, to list only spreadsheets. */
export const SPREADSHEET_FILE_TYPE = "application/vnd.google-apps.spreadsheet";
/**
 * How many files are requested per page when checking permissions (the provider gives up to 1,000).
 */
const FILES_PAGE = 100;

/** Cap of the credential file: a service key weighs about 2,500 characters. */
const CREDENTIALS_MAX_LENGTH = 20_000;
/** How long before it expires a new token is requested, in milliseconds. */
const RENEW_BEFORE_MS = 60_000;
/** The most read from the response of an error, which is only looked at to classify it. */
const ERROR_BODY_BYTES = 64 * 1024;

const ONLY_HERE = { field: "provider", equals: GOOGLE_SHEETS_ID } as const;

/** The connection fields that belong to this provider. */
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

/** An address written by the person: `https`, or `http` only if they allowed it. */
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

// ── What the person writes ─────────────────────────────────────────────────────────────

const SPREADSHEET_ID = /^[A-Za-z0-9_-]{10,128}$/;
const SHEET_URL_HOST = "docs.google.com";
const SHEET_URL_PATH = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{10,128})(?:\/|$)/;
/** The longest a sheet name is. */
const SHEET_NAME_MAX = 100;
// A cell (`B2`), a range (`A1:D500`), columns (`A:D`) or rows (`3:20`).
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
  // What was written is not repeated: it may be an address with a link permission.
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
  // The range is requested ordered (`D10:A1` is `A1:D10`): the corner where the values arrive from,
  // which is where the formats are requested from, does not depend on how the provider reads a
  // reversed range. One that cannot be located (`A:D5`) is not requested.
  const range = written === "" ? null : canonicalRange(written);
  if (written !== "" && range === null) throw invalid("The range is not valid");
  return { spreadsheet: spreadsheetOf(options.spreadsheet), sheet, range };
}

/** The range in the provider's notation: `'Hoja'!A1:D500`, with the name between quotes. */
function a1Of(target: GridTarget): string {
  const name = `'${target.sheet.replaceAll("'", "''")}'`;
  return target.range === null ? name : `${name}!${target.range}`;
}

// ── Values ─────────────────────────────────────────────────────────────────────────────

/** How many times a sheet that changes while being read is read, counting the first. */
export const MAX_READ_ATTEMPTS = 3;

/**
 * The size of the sheet grid: how many rows and columns it has, with or without data. Inserting or
 * deleting a row or a column always changes it. It is requested on its own before reading the
 * values and again in each cells request: if it is the same in all, nothing shifted between them,
 * even if the shifted rows were identical to their neighbors.
 */
const SIZE_FIELDS = "properties(gridProperties(rowCount,columnCount))";

/**
 * What is requested of each cell: its value (a number, a text, a yes or no, or the type of its
 * error) and the type of its format. Nothing more: neither the format pattern nor the message of an
 * error. And the corner of each block, to know which range it is from, and the grid size. With a
 * mask, the provider ignores `includeGridData`.
 */
const CELL_FIELDS =
  `sheets(${SIZE_FIELDS},data(startRow,startColumn,rowData(values(` +
  "effectiveValue(numberValue,stringValue,boolValue,errorValue/type)," +
  "effectiveFormat/numberFormat/type))))";

/**
 * How much the response of a cells request is aimed to weigh: half the cap of one response, so that
 * a sheet denser than calculated still fits. If it does not fit, the chunk is split in two.
 */
const CELLS_TARGET_BYTES = MAX_RESPONSE_BYTES / 2;
/** The most a cell weighs in the response, without its value: the keys and the longest format. */
const CELL_OVERHEAD_BYTES = 100;
/** How many column ranges a cells request carries, and how long their text is in the address. */
const MAX_COLUMN_RUNS = 12;
const MAX_RANGES_CHARS = 2000;

/** What the format of a cell says for each place of the read: row and column from zero. */
type Kinds = (DateKind | undefined)[][];

const DATE_KINDS: ReadonlySet<string> = new Set<DateKind>(["DATE", "TIME", "DATE_TIME"]);

function unavailable(message: string): SourceError {
  return new SourceError("unavailable", message);
}

/** The rows of a values response, as they come. */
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

/** A stretch of consecutive columns of the read, from zero and with both ends included. */
interface Run {
  readonly from: number;
  readonly to: number;
}

/**
 * The columns that bring some number, in stretches of consecutive columns: cells are requested only
 * of them, because only a number can be a date. If there are many stretches the closest are joined
 * (the request carries one range per stretch and the address has a length): the text columns that
 * end up inside are requested and compared all the same.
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
    // The smallest gap between two stretches is closed.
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

/** How much a row can weigh, at most, in the cells response: for the first chunk. */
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
 * Says whether what a cell of the cells request brings is the value the values read brought in that
 * place. A number, a text and a yes or no have to be identical. A cell empty in one has to be empty
 * (or be an empty text) in the other. An error is compared by what it is (a text in the values
 * read, an error here) and not by its text, which the documentation does not say is the same in
 * both requests.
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
  // Empty: without a value in the cell, or an empty text (what a formula that shows nothing gives).
  if (numberValue !== undefined || boolValue !== undefined) return false;
  if (errorValue !== undefined && errorValue !== null) return false;
  return stringValue === undefined || stringValue === "";
}

/** What kind of value it is, without the value: the only thing of a cell that can go to the log. */
type ValueKind = "number" | "text" | "boolean" | "error" | "empty" | "other";

/** The kind of the value the values read brought. */
function readKind(value: unknown): ValueKind {
  if (value === null || value === undefined || value === "") return "empty";
  if (typeof value === "number") return "number";
  if (typeof value === "string") return "text";
  if (typeof value === "boolean") return "boolean";
  return "other";
}

/** The kind of the value a cell of the cells request brings. */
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
 * How it was noticed that the spreadsheet changed while being read, for the log: the grid size, or
 * a cell (its row and column within what was read, from 1, and the kind of value on each side).
 * Never a value of the spreadsheet.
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

/** The format type of a cell of the cells request, if it is a date one. */
function kindOf(cell: unknown): DateKind | undefined {
  const type = (cell as { effectiveFormat?: { numberFormat?: { type?: unknown } } } | null)
    ?.effectiveFormat?.numberFormat?.type;
  return typeof type === "string" && DATE_KINDS.has(type) ? (type as DateKind) : undefined;
}

/** What a `spreadsheets.get` response brings of the requested sheet. */
interface SheetAnswer {
  /** The size of its grid, `rows x columns`. */
  readonly size: string;
  /** Its cell blocks, by the corner where each one starts. */
  readonly blocks: Map<string, readonly unknown[]>;
}

/**
 * The sheet of a `spreadsheets.get` response: the size of its grid and its cell blocks. With
 * `ranges`, the provider delivers only what touches the requested ranges (its documentation): a
 * single sheet has to come, and with its size. If not, it is not known which sheet what arrived
 * belongs to or whether it changed size: `unavailable`.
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
      // A value that is not written is zero, as in any message of this provider.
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
    // A number that is not finite does not exist in a spreadsheet: it is treated as empty.
    if (!Number.isFinite(value)) return null;
    // A date comes out as ISO text; what does not fit its format stays as the number.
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

// ── The session ────────────────────────────────────────────────────────────────────────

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

  // One token per permission: the one for reading spreadsheets and the connection test one are not
  // mixed.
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
      // A 4xx of the token exchange is the credential: a key that is not the account's, a deleted
      // account, a skewed clock. A 5xx is the provider's.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        // With the second permission, the key was already accepted for reading: what is rejected is
        // that permission, not the credential.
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

  /**
   * Requests with the token of that permission; if the provider rejects it, requests another and
   * tries again.
   */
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
      // The token expired or was revoked sooner than expected: it is discarded and a new one is
      // requested.
      await discardBody(response);
      current.delete(scope);
    }
  }

  /** The error of a response that is not a success, looking at the reason the provider gives. */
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

  /**
   * The files API address. It is checked only on using it: an error here does not get in the way of reading.
   */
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

  /** Requests from the files API with the token of the second permission. */
  async function askFiles(url: URL, signal: AbortSignal): Promise<unknown> {
    // The credential only travels to a destination the network gateway let through. Checking it is
    // asking for a name, and the gateway does not receive the signal: it is awaited without going
    // past the check's deadline or the cancellation. A name that does not resolve cannot bring down
    // the test.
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
      // Without asking for names or identifiers: of each file it only matters whether it can be
      // edited.
      const editable = (entry: unknown): boolean => {
        const flag = (entry as { capabilities?: { canEdit?: unknown } } | null)?.capabilities
          ?.canEdit;
        // A piece of data that is not yes or no does not allow saying it cannot be edited.
        if (typeof flag !== "boolean") {
          throw new SourceError("unavailable", "The service did not say whether it can be edited");
        }
        return flag;
      };

      // First the test spreadsheet, if there is one: it is what the person chose, and it is checked
      // even if the account sees more files than the cap.
      if (spreadsheet !== null) {
        const url = filesUrl(`files/${encodeURIComponent(spreadsheet)}`);
        url.searchParams.set("fields", "capabilities/canEdit");
        url.searchParams.set("supportsAllDrives", "true");
        if (editable(await askFiles(url, signal))) return "detected";
      }

      // Then, all the spreadsheets the account sees, up to the cap.
      let seen = 0;
      let pageToken: string | undefined;
      for (;;) {
        const url = filesUrl("files");
        // Also those in the trash: they are still shared with the account, and if it edits them, it
        // can write. Leaving them out would be saying `not_detected` without having looked at them.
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
        // Only a search the provider says is complete allows saying that none can be edited. If it
        // says it was left incomplete, if it does not say or if it says something else, it is not
        // known whether everything was seen.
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
          // With no spreadsheet to look at there is nothing to say: not even `not_detected`.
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
       * The body of a request, with what is left of the budget: the lesser of the cap of one
       * response and it. `null` if it went over the cap of one response (not the budget) and the
       * caller said it can split the request: what it weighed counts all the same.
       */
      async function body(response: Response, splittable = false): Promise<string | null> {
        // `left < MAX` is asked so that a budget that is not a number falls on the side of the cap.
        // The bytes of every request of this read count, also those of the cells.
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
        // Without indentation or line breaks: it weighs less, and the cap counts bytes.
        url.searchParams.set("prettyPrint", "false");
        const response = await authorized(url, ACCESS_SCOPE, signal);
        if (response.status < 200 || response.status > 299) {
          throw await failure(response, "the values of the range", signal);
        }
        return (await body(response)) ?? "";
      }

      const corner = cornerOf(target.range);

      /** The size of the sheet grid, requested on its own: the first thing of each attempt. */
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
       * The cells of some rows (`from` included, `to` excluded) in the requested column stretches:
       * the value and format of each one, in a single response. `null` if the response does not fit
       * in the cap and fewer rows have to be requested.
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
       * Compares the cells of a chunk with the values read and notes their date formats. Returns
       * the first cell that does not bring the value the read brought (the spreadsheet changed), or
       * `null` if all bring it.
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
       * The date formats of the read, or how it was noticed that the spreadsheet changed while they
       * were being requested. Each request brings the value and format of its cells in one same
       * response, and the values are compared one by one with the read: a format is only used with
       * the value that came along with it. Each request also brings the grid size, which has to be
       * that from before reading the values (`size`): an inserted or deleted row or column changes
       * it even if the shifted cells are identical to their neighbors. If a response does not fit
       * in the cap, fewer rows are requested.
       */
      async function formats(
        rows: readonly (readonly unknown[])[],
        size: string,
      ): Promise<Kinds | Difference> {
        let width = 1;
        for (const row of rows) if (row.length > width) width = row.length;
        // The longest a range of this read is in the request address.
        const longest = rectangleOf(target.sheet, corner, rows.length, width);
        const runs = numericRuns(rows, encodeURIComponent(longest).length + "&ranges=".length);
        const kinds: Kinds = [];
        // The first chunk is calculated by the most each row can weigh; the following ones, by what
        // the rows of the previous one really weighed.
        let chunk = 0;
        for (let bytes = 0; chunk < rows.length; chunk += 1) {
          bytes += heaviestRow(rows[chunk] ?? [], runs);
          if (chunk > 0 && bytes > CELLS_TARGET_BYTES) break;
        }
        for (let from = 0; from < rows.length; ) {
          const to = Math.min(rows.length, from + Math.max(1, chunk));
          const answer = await cells(runs, from, to);
          if (answer === null) {
            // It did not fit in the cap of one response: half the rows. A single row that does not
            // fit cannot be split further.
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
        // The grid size is requested before the values: that way it also ties the values read, and
        // not only the cells requests among themselves.
        const size = await gridSize();
        const rows = rowsOf(await values());
        // Without any number there is no possible date: a date arrives as a number.
        if (!rows.some((row) => row.some((value) => typeof value === "number"))) {
          return gridOf(rows, [], used);
        }
        // Values and cells are different requests: if the spreadsheet changed between them, some
        // cell no longer brings the value of the read or the grid no longer has the same size, and
        // everything is read again.
        const kinds = await formats(rows, size);
        if (Array.isArray(kinds)) return gridOf(rows, kinds, used);
        // What differed and where, never a value: to know what happened without looking at the
        // spreadsheet.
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
