// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`):
// tests and saves a connection with a link to a fake folder (`fuente-simulada.mjs`), loads from it
// a CSV and an Excel workbook with the same rows and queries them with SQL, all inside the real
// image: the workbook exercises the dependencies of its reader just as the image installed them. It
// also checks that the link, which is a secret, does not come back in what the app answers. The
// tables carry names no other case uses: they all load into the same workspace. What a case has to
// test: `docs/connectors/guide.md`, "The image case".
import assert from "node:assert/strict";
import { FILE_NAME, LINK_KEY, WORKBOOK_NAME } from "./fuente-simulada.mjs";

/** The `id` of the connector manifest. */
export const connectorId = "remote-file";

/** `ctx`: see `packages/connector-postgres/imagen/caso.mjs`. */
export async function run(ctx) {
  const fuente = ctx.fuenteUrl(connectorId);
  const config = {
    provider: "link",
    link: `${fuente}/compartido/${LINK_KEY}/`,
    testFile: FILE_NAME,
    allowPlainHttp: true,
  };

  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId, config }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);
  // With a link it cannot be known whether the credential writes: the test says so.
  assert.equal(tested.json.report.writeAccess, "unknown", tested.text);
  assert.ok(!tested.text.includes(LINK_KEY), "el enlace volvió en la prueba de conexión");

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Archivo remoto de prueba", connectorId, config }),
  });
  assert.equal(created.status, 201, created.text);
  assert.ok(!created.text.includes(LINK_KEY), "el enlace volvió al guardar la conexión");
  const connectionId = created.json.connection.id;

  // The two files give the same table: the same reading, with the same types.
  const rows = [
    [1, "norte", "100"],
    [2, "sur", "250.5"],
    [3, null, null],
  ];
  for (const [table, file] of [
    ["pedidos_remotos_csv", FILE_NAME],
    ["pedidos_remotos_libro", WORKBOOK_NAME],
  ]) {
    const loaded = await ctx.api(`/connections/${connectionId}/resources/load`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ table, options: { file, header: true }, typeOverrides: {} }),
    });
    assert.equal(loaded.status, 200, loaded.text);
    const events = loaded.text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const done = events.find((event) => event.type === "done");
    assert.ok(done, `la carga de ${file} no terminó con done: ${loaded.text}`);
    assert.equal(done.table.rowCount, 3);
    assert.ok(!loaded.text.includes(LINK_KEY), "el enlace volvió en la carga");

    const ran = await ctx.api("/queries/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connectionId,
        text: `SELECT id, region, monto FROM ${table} ORDER BY id`,
      }),
    });
    assert.equal(ran.status, 200, ran.text);
    assert.deepEqual(ran.json.rows, rows, `las filas de ${file}`);
  }
}
