// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`): prueba una conexión, sube un CSV, lo carga en
// el almacén y lo consulta, todo dentro de la imagen real. Qué tiene que probar un caso:
// `docs/conectores/guia.md`, "El caso de la imagen".
import assert from "node:assert/strict";

/** El `id` del manifiesto del conector. */
export const connectorId = "files";

/** `ctx`: ver `packages/connector-postgres/imagen/caso.mjs`. */
export async function run(ctx) {
  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId, config: {} }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Archivos de prueba", connectorId, config: {} }),
  });
  assert.equal(created.status, 201, created.text);
  const connectionId = created.json.connection.id;

  const csv = Buffer.from("id,nombre\n1,alfa\n2,beta\n", "utf8");
  const started = await ctx.api(`/connections/${connectionId}/files`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "articulos.csv", size: csv.byteLength }),
  });
  assert.equal(started.status, 201, started.text);
  const uploadId = started.json.upload.id;

  const uploaded = await ctx.api(`/connections/${connectionId}/files/${uploadId}/parts/0`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body: csv,
  });
  assert.equal(uploaded.status, 204, uploaded.text);

  const completed = await ctx.api(`/connections/${connectionId}/files/${uploadId}/complete`, {
    method: "POST",
  });
  assert.equal(completed.status, 200, completed.text);

  const loaded = await ctx.api(`/connections/${connectionId}/files/${uploadId}/load`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ table: "articulos_csv" }),
  });
  assert.equal(loaded.status, 200, loaded.text);
  const events = loaded.text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const done = events.find((e) => e.type === "done");
  assert.ok(done, `la carga no terminó con done: ${loaded.text}`);
  assert.equal(done.table.rowCount, 2);

  const ran = await ctx.api("/queries/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      connectionId,
      text: 'SELECT id, nombre FROM "articulos_csv" ORDER BY id',
    }),
  });
  assert.equal(ran.status, 200, ran.text);
  assert.deepEqual(ran.json.rows, [
    [1, "alfa"],
    [2, "beta"],
  ]);
}
