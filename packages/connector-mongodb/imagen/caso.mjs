// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`). Corre dentro de la imagen real: comprueba que
// el conector carga, abre una conexión y lee de un MongoDB de verdad con lo que la imagen instaló
// (`mongodb` incluido), y que lo cargado se consulta. Qué tiene que probar un caso:
// `docs/connectors/guide.md`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** El `id` del manifiesto del conector. */
export const connectorId = "mongodb";

const rootPassword = randomBytes(16).toString("hex");
const password = randomBytes(16).toString("hex");
const DATABASE = "prueba";

const shell = (script, database) => [
  "mongosh",
  "--quiet",
  "-u",
  "raiz",
  "-p",
  rootPassword,
  "--authenticationDatabase",
  "admin",
  "--eval",
  script,
  `mongodb://127.0.0.1:27017/${database}`,
];

/** El MongoDB de la fuente: la prueba de la imagen lo levanta en su red. */
export const servicio = {
  imagen: "mongo:8.0",
  entorno: { MONGO_INITDB_ROOT_USERNAME: "raiz", MONGO_INITDB_ROOT_PASSWORD: rootPassword },
  // Con la cuenta: mientras la imagen prepara la base, todavía no existe.
  listo: shell("db.runCommand({ ping: 1 }).ok", "admin"),
};

const json = (body) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export async function run(ctx) {
  const source = ctx.servicio(connectorId);
  source.exec(
    shell(
      `
        db.pedidos.insertMany([
          { _id: 1, cliente: { nombre: "Ana" }, total: Decimal128("100.50"), creado: ISODate("2031-03-04T10:00:00Z") },
          { _id: 2, cliente: { nombre: "Beto", correo: "beto@ejemplo.test" }, total: Decimal128("250"), creado: null },
        ]);
        db.createUser({ user: "lector", pwd: "${password}", roles: ["read"] });
      `,
      DATABASE,
    ),
  );
  const config = {
    servers: source.host,
    database: DATABASE,
    user: "lector",
    password,
    authDatabase: DATABASE,
    sslMode: "disable",
  };

  const tested = await ctx.api("/connections/test", json({ connectorId, config }));
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);
  assert.equal(tested.json.report.writeAccess, "not_detected", tested.text);

  const created = await ctx.api(
    "/connections",
    json({ name: "MongoDB de prueba", connectorId, config }),
  );
  assert.equal(created.status, 201, created.text);
  const connectionId = created.json.connection.id;

  // El nombre de una tabla es único en el espacio, y los casos de todos los conectores lo comparten.
  const loaded = await ctx.api(
    `/connections/${connectionId}/resources/load`,
    json({ table: "pedidos_mongodb", options: { collection: "pedidos" }, typeOverrides: {} }),
  );
  assert.equal(loaded.status, 200, loaded.text);
  const done = loaded.text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((event) => event.type === "done");
  assert.ok(done, `la carga no terminó con done: ${loaded.text}`);
  assert.equal(done.table.rowCount, 2);

  const ran = await ctx.api(
    "/queries/run",
    json({
      connectionId,
      text: 'SELECT _id, "cliente.nombre", "cliente.correo", total FROM pedidos_mongodb ORDER BY _id',
    }),
  );
  assert.equal(ran.status, 200, ran.text);
  assert.deepEqual(ran.json.rows, [
    [1, "Ana", null, "100.50"],
    [2, "Beto", "beto@ejemplo.test", "250"],
  ]);
}
