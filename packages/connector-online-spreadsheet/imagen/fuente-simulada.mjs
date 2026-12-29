// The fake source of the image case: the exchange of the signed request for an access token and the
// values API of a spreadsheet, with a single invented spreadsheet. The test runs it in a container
// on the same network as the app, under `/online-spreadsheet/`. It imports nothing (it is loaded as
// a standalone module); the case also loads it, to read the constants.
//
// It does not check the request signature (it cannot import anything to do so), but it does check
// what it says: who issues it, whom it goes to and that it asks for one of the two permissions the
// connector asks for, both read-only: that of reading spreadsheets (with one token, for the load)
// and that of seeing the data of the files (with another, only for the connection test). Each API
// answers only to the token of its permission, and the files one says that the account is
// read-only.
export const SHEET_ID = "1PlanillaInventadaDeLaImagen0123456789abc";
export const SHEET_EMAIL = "lectora@proyecto-inventado.ejemplo.test";
export const SHEET_TOKEN = "ya29.ficha-inventada-de-la-imagen";
export const FILES_TOKEN = "ya29.ficha-de-archivos-inventada-de-la-imagen";
export const READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
export const FILES_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";

/**
 * What the `Pedidos` sheet holds: the header and three rows (the last one, shorter). The `fecha`
 * column holds serial numbers (the days since 30 December 1899: 47911 is 2031-03-04) and its format
 * is the date one: what says which cell is a date is that format, which arrives next to the cell
 * value in the same request.
 */
const ROWS = [
  ["id", "region", "monto", "fecha"],
  [1, "norte", 100, 47911],
  [2, "sur", 250.5, 47912],
  [3],
];
/**
 * What the connector asks of the cells: only the columns that bring some number (`id` on one side,
 * `monto` and `fecha` on the other), of the rows the values brought, and of each cell its value and
 * the type of its format.
 */
const CELL_RANGES = ["'Pedidos'!A1:A4", "'Pedidos'!C1:D4"];
const CELL_FIELDS =
  "sheets(properties(gridProperties(rowCount,columnCount))," +
  "data(startRow,startColumn,rowData(values(" +
  "effectiveValue(numberValue,stringValue,boolValue,errorValue/type)," +
  "effectiveFormat/numberFormat/type))))";
/**
 * The size of the sheet grid. The connector asks for it on its own before reading the values, and
 * again with the cells: if it is not the same, the sheet changed in between.
 */
const SIZE_FIELDS = "sheets(properties(gridProperties(rowCount,columnCount)))";
const GRID = { gridProperties: { rowCount: 1000, columnCount: 26 } };

/** The cell as the cells request delivers it: its value and, in the `fecha` column, its format. */
function celda(fila, columna) {
  const valor = ROWS[fila]?.[columna];
  if (valor === undefined) return {};
  return {
    effectiveValue: typeof valor === "number" ? { numberValue: valor } : { stringValue: valor },
    ...(columna === 3 && fila > 0 ? { effectiveFormat: { numberFormat: { type: "DATE" } } } : {}),
  };
}

/** One block per requested range: columns `desde` to `hasta` of all the rows. */
function bloque(desde, hasta) {
  return {
    // What is zero is not written.
    ...(desde === 0 ? {} : { startColumn: desde }),
    rowData: ROWS.map((_, fila) => ({
      values: Array.from({ length: hasta - desde + 1 }, (_, at) => celda(fila, desde + at)),
    })),
  };
}

/**
 * `p`: `{ path, search, method, headers, readJson(req), sendJson(res, status, body) }`. Returns whether it
 * answered.
 */
export default async function atender(req, res, p) {
  const { path, method, sendJson } = p;

  if (path === "/oauth2/token" && method === "POST") {
    const body = await p.readJson(req);
    const raw = typeof body.raw === "string" ? body.raw : "";
    const form = new URLSearchParams(raw);
    const parts = (form.get("assertion") ?? "").split(".");
    let claims = {};
    try {
      claims = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
    } catch {
      claims = {};
    }
    const valid =
      form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" &&
      parts.length === 3 &&
      claims.iss === SHEET_EMAIL &&
      (claims.scope === READ_SCOPE || claims.scope === FILES_SCOPE) &&
      typeof claims.aud === "string" &&
      claims.aud.endsWith("/oauth2/token");
    if (valid) {
      const access_token = claims.scope === FILES_SCOPE ? FILES_TOKEN : SHEET_TOKEN;
      sendJson(res, 200, { access_token, expires_in: 3599, token_type: "Bearer" });
    } else
      sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid JWT Signature." });
    return true;
  }

  if (path === "/drive/v3/files" || path.startsWith("/drive/v3/files/")) {
    if ((p.headers.authorization ?? "") !== `Bearer ${FILES_TOKEN}`) {
      sendJson(res, 401, { error: { code: 401, status: "UNAUTHENTICATED" } });
      return true;
    }
    if (method !== "GET") {
      sendJson(res, 405, { error: { code: 405, status: "METHOD_NOT_ALLOWED" } });
      return true;
    }
    // The account sees the spreadsheet and can only read it.
    if (path === "/drive/v3/files") {
      sendJson(res, 200, {
        incompleteSearch: false,
        files: [{ capabilities: { canEdit: false } }],
      });
    } else if (path === `/drive/v3/files/${SHEET_ID}`) {
      sendJson(res, 200, { capabilities: { canEdit: false } });
    } else {
      sendJson(res, 404, { error: { code: 404, status: "NOT_FOUND" } });
    }
    return true;
  }

  if (path.startsWith("/v4/spreadsheets/")) {
    if ((p.headers.authorization ?? "") !== `Bearer ${SHEET_TOKEN}`) {
      sendJson(res, 401, { error: { code: 401, status: "UNAUTHENTICATED" } });
      return true;
    }
    if (method !== "GET") {
      sendJson(res, 405, { error: { code: 405, status: "METHOD_NOT_ALLOWED" } });
      return true;
    }
    const [id, kind, range] = path.slice("/v4/spreadsheets/".length).split(/\/(values)\//);
    if (id !== SHEET_ID) {
      sendJson(res, 404, { error: { code: 404, status: "NOT_FOUND" } });
      return true;
    }
    if (kind === undefined) {
      const query = new URLSearchParams(p.search);
      // The cells: the value of each one and the type of its format. The `fecha` column is a date
      // one and the others have the default format, which is not written. Only the columns with
      // numbers are requested, without indentation, and nothing more than those two fields.
      if (query.has("ranges") && query.get("fields") === SIZE_FIELDS) {
        if (query.get("ranges") !== "'Pedidos'" || query.get("prettyPrint") !== "false") {
          sendJson(res, 400, { error: { code: 400, status: "INVALID_ARGUMENT" } });
          return true;
        }
        sendJson(res, 200, { sheets: [{ properties: GRID }] });
        return true;
      }
      if (query.has("ranges")) {
        if (
          JSON.stringify(query.getAll("ranges")) !== JSON.stringify(CELL_RANGES) ||
          query.get("fields") !== CELL_FIELDS ||
          query.get("prettyPrint") !== "false"
        ) {
          sendJson(res, 400, { error: { code: 400, status: "INVALID_ARGUMENT" } });
          return true;
        }
        sendJson(res, 200, { sheets: [{ properties: GRID, data: [bloque(0, 0), bloque(2, 3)] }] });
        return true;
      }
      sendJson(res, 200, { spreadsheetId: SHEET_ID });
      return true;
    }
    if (decodeURIComponent(range ?? "").split("!")[0] !== "'Pedidos'") {
      sendJson(res, 400, { error: { code: 400, status: "INVALID_ARGUMENT" } });
      return true;
    }
    // Dates as serial numbers: the only thing the connector asks for.
    if (new URLSearchParams(p.search).get("dateTimeRenderOption") !== "SERIAL_NUMBER") {
      sendJson(res, 400, { error: { code: 400, status: "INVALID_ARGUMENT" } });
      return true;
    }
    sendJson(res, 200, { range: "'Pedidos'!A1:D1000", majorDimension: "ROWS", values: ROWS });
    return true;
  }
  return false;
}
