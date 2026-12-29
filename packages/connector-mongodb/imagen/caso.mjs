// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`).
// It runs inside the real image: it checks that the connector loads, opens a connection and reads
// from a real MongoDB with what the image installed (`mongodb` included), and that what is loaded
// can be queried. What a case has to test: `docs/connectors/guide.md`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** The `id` of the connector manifest. */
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

/** The source's MongoDB: the image test brings it up on its network. */
export const servicio = {
  imagen: "mongo:8.0",
  entorno: { MONGO_INITDB_ROOT_USERNAME: "raiz", MONGO_INITDB_ROOT_PASSWORD: rootPassword },
  // With the account: while the image prepares the database, it does not exist yet.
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

  // The name of a table is unique in the workspace, and the cases of all connectors share it.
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
