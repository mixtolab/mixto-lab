// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`): prueba y guarda una conexión contra un
// servicio HTTP de mentira (`fuente-simulada.mjs`) dentro de la imagen real. Qué tiene que probar
// un caso: `docs/conectores/guia.md`, "El caso de la imagen".
import assert from "node:assert/strict";
import { API_BEARER_TOKEN } from "./fuente-simulada.mjs";

/** El `id` del manifiesto del conector. */
export const connectorId = "http-json";

/** `ctx`: ver `packages/connector-postgres/imagen/caso.mjs`. */
export async function run(ctx) {
  const config = {
    baseUrl: `${ctx.fuenteUrl(connectorId)}/api`,
    authType: "bearer",
    token: API_BEARER_TOKEN,
    testPath: "/health",
    allowPlainHttp: true,
  };

  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId, config }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "API de prueba", connectorId, config }),
  });
  assert.equal(created.status, 201, created.text);

  const retested = await ctx.api(`/connections/${created.json.connection.id}/test`, {
    method: "POST",
  });
  assert.equal(retested.status, 200, retested.text);
  assert.equal(retested.json.report.ok, true, retested.text);
}
