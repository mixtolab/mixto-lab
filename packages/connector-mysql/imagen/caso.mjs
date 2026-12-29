// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`).
// It runs inside the real image: it checks that the connector loads, opens an encrypted connection
// and reads from a real MySQL with what the image installed (`mysql2` included). What a case has to
// test: `docs/connectors/guide.md`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** The `id` of the connector manifest. */
export const connectorId = "mysql";

const rootPassword = randomBytes(16).toString("hex");
const password = randomBytes(16).toString("hex");
export const DATABASE = "prueba";

/** The source's MySQL: the image test brings it up on its network. */
export const servicio = {
  imagen: "mysql:8.4",
  entorno: { MYSQL_ROOT_PASSWORD: rootPassword, MYSQL_DATABASE: DATABASE },
  // Over TCP: while the image prepares the database it only serves through the local socket.
  listo: ["mysql", "-h", "127.0.0.1", "-uroot", `-p${rootPassword}`, "-e", "SELECT 1"],
};

/**
 * The same for the two connection types of the package: with the source's `mysql` client a table
 * and a read-only account are loaded, and through the app's API it is tested, saved and read.
 * `caso-mariadb.mjs` runs it against a MariaDB.
 */
export async function probar(ctx, { id, cliente, clave, sslMode, nombre }) {
  const source = ctx.servicio(id);
  source.exec([cliente, "-uroot", `-p${clave}`, DATABASE], {
    input: `
      CREATE TABLE articulos (id integer PRIMARY KEY, nombre varchar(40) NOT NULL);
      INSERT INTO articulos (id, nombre) VALUES (1, 'alfa'), (2, 'beta');
      CREATE USER 'lector'@'%' IDENTIFIED BY '${password}';
      GRANT SELECT ON ${DATABASE}.* TO 'lector'@'%';
    `,
  });
  const config = {
    host: source.host,
    port: 3306,
    database: DATABASE,
    user: "lector",
    password,
    sslMode,
  };

  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId: id, config }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: nombre, connectorId: id, config }),
  });
  assert.equal(created.status, 201, created.text);

  const ran = await ctx.api("/queries/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      connectionId: created.json.connection.id,
      text: "SELECT id, nombre FROM articulos ORDER BY id",
    }),
  });
  assert.equal(ran.status, 200, ran.text);
  assert.deepEqual(ran.json.rows, [
    [1, "alfa"],
    [2, "beta"],
  ]);
}

export const run = (ctx) =>
  probar(ctx, {
    id: connectorId,
    cliente: "mysql",
    clave: rootPassword,
    // The MySQL image brings its own certificate: it is encrypted without verifying it.
    sslMode: "require",
    nombre: "MySQL de prueba",
  });
