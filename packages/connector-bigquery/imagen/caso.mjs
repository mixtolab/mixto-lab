// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`): firma la llave, pide la ficha y ejecuta una
// consulta contra la bodega de mentira (`fuente-simulada.mjs`) dentro de la imagen real. Qué tiene
// que probar un caso: `docs/conectores/guia.md`, "El caso de la imagen".
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { BQ_PROJECT_ID } from "./fuente-simulada.mjs";

/** El `id` del manifiesto del conector. */
export const connectorId = "bigquery";

/** `ctx`: ver `packages/connector-postgres/imagen/caso.mjs`. */
export async function run(ctx) {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const credentials = JSON.stringify({
    type: "service_account",
    project_id: BQ_PROJECT_ID,
    client_email: "lector@proyecto-prueba.ejemplo.test",
    private_key: privateKey,
  });
  const fuente = ctx.fuenteUrl(connectorId);
  const config = {
    credentials,
    projectId: BQ_PROJECT_ID,
    apiUrl: fuente,
    tokenUrl: `${fuente}/token`,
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
    body: JSON.stringify({ name: "Bodega de prueba", connectorId, config }),
  });
  assert.equal(created.status, 201, created.text);

  const ran = await ctx.api("/queries/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectionId: created.json.connection.id, text: "SELECT 42 AS n" }),
  });
  assert.equal(ran.status, 200, ran.text);
  assert.deepEqual(ran.json.rows, [[42]]);
}
