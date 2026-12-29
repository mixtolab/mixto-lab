// The fake source of the image case: the access token exchange and the warehouse REST API. The test
// runs it in a container on the same network as the app, under `/bigquery/`. It imports nothing (it
// is loaded as a standalone module); the case also loads it, to read the constants.
export const BQ_PROJECT_ID = "proyecto-prueba";
export const BQ_ACCESS_TOKEN = "ficha-bodega-inventada";

/**
 * `p`: `{ path, method, headers, readJson(req), sendJson(res, status, body) }`. Returns whether it
 * answered.
 */
export default async function atender(req, res, p) {
  const { path, method, sendJson } = p;

  // Access token exchange.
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

  // Warehouse REST API.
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
