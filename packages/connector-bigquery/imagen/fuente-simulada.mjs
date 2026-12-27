// La fuente de mentira del caso de la imagen: el intercambio de ficha de acceso y la API REST de
// la bodega. La prueba la corre en un contenedor de la misma red que la app, bajo `/bigquery/`. No
// importa nada (se carga como un módulo suelto); la carga también el caso, para leer las constantes.
export const BQ_PROJECT_ID = "proyecto-prueba";
export const BQ_ACCESS_TOKEN = "ficha-bodega-inventada";

/** `p`: `{ path, method, headers, readJson(req), sendJson(res, status, body) }`. Devuelve si respondió. */
export default async function atender(req, res, p) {
  const { path, method, sendJson } = p;

  // Intercambio de ficha de acceso.
  if (path === "/token" && method === "POST") {
    const body = await p.readJson(req);
    const raw = typeof body.raw === "string" ? body.raw : "";
    const assertion = new URLSearchParams(raw).get("assertion") ?? "";
    if (assertion.split(".").length !== 3) {
      sendJson(res, 400, { error: "invalid_grant", error_description: "assertion faltante" });
    } else {
      sendJson(res, 200, { access_token: BQ_ACCESS_TOKEN, expires_in: 3600, token_type: "Bearer" });
    }
    return true;
  }

  // API REST de la bodega.
  if (path.startsWith("/bigquery/v2/projects/")) {
    if ((p.headers.authorization ?? "") !== `Bearer ${BQ_ACCESS_TOKEN}`) {
      sendJson(res, 401, { error: { code: 401, message: "unauthorized" } });
      return true;
    }
    const base = `/bigquery/v2/projects/${BQ_PROJECT_ID}`;
    if (path === `${base}/datasets` && method === "GET") {
      sendJson(res, 200, { datasets: [{ datasetReference: { datasetId: "ventas" } }] });
      return true;
    }
    if (path === `${base}/datasets/ventas/tables` && method === "GET") {
      sendJson(res, 200, { tables: [{ tableReference: { tableId: "pedidos" } }] });
      return true;
    }
    if (path === `${base}/datasets/ventas/tables/pedidos:testIamPermissions` && method === "POST") {
      sendJson(res, 200, { permissions: [] });
      return true;
    }
    if (path === `${base}/jobs` && method === "POST") {
      const body = await p.readJson(req);
      if (body?.configuration?.dryRun) {
        sendJson(res, 200, {
          jobReference: { projectId: BQ_PROJECT_ID, location: "US" },
          statistics: { query: { statementType: "SELECT", totalBytesProcessed: "128" } },
        });
      } else {
        sendJson(res, 200, {
          jobReference: {
            projectId: BQ_PROJECT_ID,
            jobId: body?.jobReference?.jobId ?? "mixto_sim",
            location: "US",
          },
        });
      }
      return true;
    }
    if (path.startsWith(`${base}/queries/`) && method === "GET") {
      const jobId = path.slice(`${base}/queries/`.length);
      sendJson(res, 200, {
        jobComplete: true,
        jobReference: { projectId: BQ_PROJECT_ID, jobId, location: "US" },
        totalBytesProcessed: "128",
        schema: { fields: [{ name: "n", type: "INTEGER", mode: "REQUIRED" }] },
        rows: [{ f: [{ v: "42" }] }],
      });
      return true;
    }
  }
  return false;
}
