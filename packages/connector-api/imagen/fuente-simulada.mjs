// La fuente de mentira del caso de la imagen: un servicio HTTP con JSON. La prueba la corre en un
// contenedor de la misma red que la app, bajo `/http-json/`. No importa nada (se carga como un
// módulo suelto); la carga también el caso, para leer las constantes.
export const API_BEARER_TOKEN = "clave-api-inventada";

/** `p`: `{ path, method, headers, readJson(req), sendJson(res, status, body) }`. Devuelve si respondió. */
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
