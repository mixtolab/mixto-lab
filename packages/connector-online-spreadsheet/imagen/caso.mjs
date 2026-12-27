// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`): firma una llave de cuenta de servicio, prueba
// y guarda una conexión contra una planilla de mentira (`fuente-simulada.mjs`, con su API de
// archivos para la advertencia de escritura), carga una hoja al
// almacén y la consulta con SQL, todo dentro de la imagen real. Qué tiene que probar un caso:
// `docs/conectores/guia.md`, "El caso de la imagen".
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { SHEET_EMAIL, SHEET_ID } from "./fuente-simulada.mjs";

/** El `id` del manifiesto del conector. */
export const connectorId = "online-spreadsheet";

/** `ctx`: ver `packages/connector-postgres/imagen/caso.mjs`. */
export async function run(ctx) {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const credentials = JSON.stringify({
    type: "service_account",
    client_email: SHEET_EMAIL,
    private_key: privateKey,
  });
  const fuente = ctx.fuenteUrl(connectorId);
  const config = {
    provider: "google-sheets",
    credentials,
    apiUrl: fuente,
    tokenUrl: `${fuente}/oauth2/token`,
    driveUrl: fuente,
    testSpreadsheet: SHEET_ID,
    allowPlainHttp: true,
  };

  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId, config }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);
  // La cuenta de la fuente solo lee: la prueba lo averigua con el segundo permiso.
  assert.equal(tested.json.report.writeAccess, "not_detected", tested.text);

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Planilla de prueba", connectorId, config }),
  });
  assert.equal(created.status, 201, created.text);
  const connectionId = created.json.connection.id;

  const loaded = await ctx.api(`/connections/${connectionId}/resources/load`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      table: "pedidos",
      options: { spreadsheet: SHEET_ID, sheet: "Pedidos", header: true },
      typeOverrides: {},
    }),
  });
  assert.equal(loaded.status, 200, loaded.text);
  const events = loaded.text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const done = events.find((event) => event.type === "done");
  assert.ok(done, `la carga no terminó con done: ${loaded.text}`);
  assert.equal(done.table.rowCount, 3);

  const ran = await ctx.api("/queries/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      connectionId,
      text: "SELECT id, region, monto, fecha FROM pedidos ORDER BY id",
    }),
  });
  assert.equal(ran.status, 200, ran.text);
  assert.deepEqual(ran.json.rows, [
    [1, "norte", "100", "2031-03-04"],
    [2, "sur", "250.5", "2031-03-05"],
    [3, null, null, null],
  ]);
  // La columna de fechas llegó como `date`, por el formato de sus celdas.
  const column = done.table.columns?.find((one) => one.name === "fecha");
  assert.equal(column?.type, "date", loaded.text);
}
