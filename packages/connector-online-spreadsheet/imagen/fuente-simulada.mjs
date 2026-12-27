// La fuente de mentira del caso de la imagen: el cambio del pedido firmado por una ficha de acceso
// y la API de valores de una planilla, con una sola planilla inventada. La prueba la corre en un
// contenedor de la misma red que la app, bajo `/online-spreadsheet/`. No importa nada (se carga
// como un módulo suelto); la carga también el caso, para leer las constantes.
//
// No revisa la firma del pedido (no puede importar nada para hacerlo), pero sí lo que dice: quién
// lo emite, a quién va y que pida uno de los dos permisos que el conector pide, los dos de solo
// lectura: el de leer planillas (con una ficha, para la carga) y el de ver los datos de los
// archivos (con otra, solo para la prueba de conexión). Cada API responde solo a la ficha de su
// permiso, y la de archivos dice que la cuenta es solo lectora.
export const SHEET_ID = "1PlanillaInventadaDeLaImagen0123456789abc";
export const SHEET_EMAIL = "lectora@proyecto-inventado.ejemplo.test";
export const SHEET_TOKEN = "ya29.ficha-inventada-de-la-imagen";
export const FILES_TOKEN = "ya29.ficha-de-archivos-inventada-de-la-imagen";
export const READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
export const FILES_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";

/**
 * Lo que guarda la hoja `Pedidos`: el encabezado y tres filas (la última, más corta). La columna
 * `fecha` guarda números de serie (los días desde el 30 de diciembre de 1899: 47911 es el
 * 2031-03-04) y su formato es el de fecha: lo que dice qué celda es una fecha es ese formato, que
 * llega junto al valor de la celda en el mismo pedido.
 */
const ROWS = [
  ["id", "region", "monto", "fecha"],
  [1, "norte", 100, 47911],
  [2, "sur", 250.5, 47912],
  [3],
];
/**
 * Lo que pide el conector de las celdas: solo las columnas que traen algún número (`id` por un
 * lado, `monto` y `fecha` por otro), de las filas que trajeron los valores, y de cada celda su
 * valor y el tipo de su formato.
 */
const CELL_RANGES = ["'Pedidos'!A1:A4", "'Pedidos'!C1:D4"];
const CELL_FIELDS =
  "sheets(properties(gridProperties(rowCount,columnCount))," +
  "data(startRow,startColumn,rowData(values(" +
  "effectiveValue(numberValue,stringValue,boolValue,errorValue/type)," +
  "effectiveFormat/numberFormat/type))))";
/**
 * El tamaño de la cuadrícula de la hoja. El conector lo pide solo antes de leer los valores, y
 * otra vez con las celdas: si no es el mismo, la hoja cambió en medio.
 */
const SIZE_FIELDS = "sheets(properties(gridProperties(rowCount,columnCount)))";
const GRID = { gridProperties: { rowCount: 1000, columnCount: 26 } };

/** La celda como la entrega el pedido de celdas: su valor y, en la columna `fecha`, su formato. */
function celda(fila, columna) {
  const valor = ROWS[fila]?.[columna];
  if (valor === undefined) return {};
  return {
    effectiveValue: typeof valor === "number" ? { numberValue: valor } : { stringValue: valor },
    ...(columna === 3 && fila > 0 ? { effectiveFormat: { numberFormat: { type: "DATE" } } } : {}),
  };
}

/** Un bloque por rango pedido: las columnas `desde` a `hasta` de todas las filas. */
function bloque(desde, hasta) {
  return {
    // Lo que vale cero no se escribe.
    ...(desde === 0 ? {} : { startColumn: desde }),
    rowData: ROWS.map((_, fila) => ({
      values: Array.from({ length: hasta - desde + 1 }, (_, at) => celda(fila, desde + at)),
    })),
  };
}

/** `p`: `{ path, search, method, headers, readJson(req), sendJson(res, status, body) }`. Devuelve si respondió. */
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
    // La cuenta ve la planilla y solo la puede leer.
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
      // Las celdas: el valor de cada una y el tipo de su formato. La columna `fecha` es de fecha y
      // las demás tienen el formato por defecto, que no se escribe. Se piden solo las columnas con
      // números, sin sangría, y nada más que esos dos campos.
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
    // Las fechas como número de serie: lo único que el conector pide.
    if (new URLSearchParams(p.search).get("dateTimeRenderOption") !== "SERIAL_NUMBER") {
      sendJson(res, 400, { error: { code: 400, status: "INVALID_ARGUMENT" } });
      return true;
    }
    sendJson(res, 200, { range: "'Pedidos'!A1:D1000", majorDimension: "ROWS", values: ROWS });
    return true;
  }
  return false;
}
