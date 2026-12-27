// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`): prueba y guarda una conexión con un enlace a
// una carpeta de mentira (`fuente-simulada.mjs`), carga de ella un CSV y un libro de Excel con las
// mismas filas y los consulta con SQL, todo dentro de la imagen real: el libro ejercita las
// dependencias de su lector tal como la imagen las instaló. Comprueba también que el enlace, que es
// un secreto, no vuelve en lo que responde la app. Las tablas llevan nombres que ningún otro caso
// usa: todos cargan en el mismo espacio. Qué tiene que probar un caso: `docs/conectores/guia.md`, "El
// caso de la imagen".
import assert from "node:assert/strict";
import { FILE_NAME, LINK_KEY, WORKBOOK_NAME } from "./fuente-simulada.mjs";

/** El `id` del manifiesto del conector. */
export const connectorId = "remote-file";

/** `ctx`: ver `packages/connector-postgres/imagen/caso.mjs`. */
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
  // Con un enlace no se puede saber si la credencial escribe: la prueba lo dice.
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

  // Los dos archivos dan la misma tabla: la misma lectura, con los mismos tipos.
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
