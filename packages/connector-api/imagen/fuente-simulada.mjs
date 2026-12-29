// The fake source of the image case: an HTTP service with JSON. The test runs it in a container on
// the same network as the app, under `/http-json/`. It imports nothing (it is loaded as a
// standalone module); the case also loads it, to read the constants.
export const API_BEARER_TOKEN = "clave-api-inventada";

/**
 * `p`: `{ path, method, headers, readJson(req), sendJson(res, status, body) }`. Returns whether it
 * answered.
 */
export default async function atender(_req, res, p) {
  const auth = p.headers.authorization ?? "";
  if (p.path === "/api/health" || p.path === "/api/items") {
    if (auth !== `Bearer ${API_BEARER_TOKEN}`) {
      p.sendJson(res, 401, { error: "unauthorized" });
      return true;
    }
    p.sendJson(
      res,
      200,
      p.path === "/api/health"
        ? { ok: true }
        : {
            items: [
              { id: 1, nombre: "uno" },
              { id: 2, nombre: "dos" },
            ],
          },
    );
    return true;
  }
  return false;
}
