// The fake source of the image case: a folder shared by link, with two invented files that hold the
// same table: a CSV and an Excel workbook. The test runs it in a container on the same network as
// the app, under `/remote-file/`. It imports nothing (it is loaded as a standalone module); the
// case also loads it, to read the constants.
//
// It answers like any server that shares files with whoever has the link: with the good key it
// delivers the file; with another, or a file that is not there, 404. The folder is not listed
// (403). Any method other than `GET` answers 405: the connector should never send any.
export const LINK_KEY = "clave-inventada-del-enlace-de-la-imagen-0123456789";
export const FILE_NAME = "pedidos.csv";
export const WORKBOOK_NAME = "pedidos.xlsx";

/** The file: the header and three rows (the last one, with empty values). */
const CSV = "id,region,monto\n1,norte,100\n2,sur,250.5\n3,,\n";

/**
 * The same rows in an Excel workbook, with a `Pedidos` sheet, shared strings and its parts
 * compressed: the load exercises, inside the image, the dependencies of the workbook reader. It was
 * built by `workbookBytes` of `@mixto/source-kit/testing/workbook` with
 * `[["id", "region", "monto"], [1, "norte", 100], [2, "sur", 250.5], [3, null, null]]`, in base64.
 */
const WORKBOOK = [
  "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",
].join("");

/**
 * `p`: `{ path, method, headers, readJson(req), sendJson(res, status, body) }`. Returns whether it
 * answered.
 */
export default async function atender(_req, res, p) {
  const { path, method } = p;
  if (method !== "GET") {
    res.writeHead(405, { allow: "GET" });
    res.end();
    return true;
  }
  const prefix = `/compartido/${LINK_KEY}/`;
  if (!path.startsWith(prefix)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
    return true;
  }
  const name = decodeURIComponent(path.slice(prefix.length));
  if (name === "") {
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("Listing is not allowed");
    return true;
  }
  if (name === WORKBOOK_NAME) {
    const body = Buffer.from(WORKBOOK, "base64");
    res.writeHead(200, {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-length": body.length,
    });
    res.end(body);
    return true;
  }
  if (name !== FILE_NAME) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
    return true;
  }
  const body = Buffer.from(CSV, "utf8");
  res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-length": body.length });
  res.end(body);
  return true;
}
