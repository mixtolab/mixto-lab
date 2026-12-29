// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`):
// tests and saves a connection against a fake HTTP service (`fuente-simulada.mjs`) inside the real
// image. What a case has to test: `docs/connectors/guide.md`, "The image case".
import assert from "node:assert/strict";
import { API_BEARER_TOKEN } from "./fuente-simulada.mjs";

/** The `id` of the connector manifest. */
export const connectorId = "http-json";

/** `ctx`: see `packages/connector-postgres/imagen/caso.mjs`. */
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
