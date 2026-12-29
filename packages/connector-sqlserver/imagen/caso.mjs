// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`). It
// runs inside the real image: it checks that the connector loads, opens an encrypted connection and
// reads from a real SQL Server with what the image installed (`tedious` with its patch included). What
// a case has to test: `docs/connectors/guide.md`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** The `id` of the connector manifest. */
export const connectorId = "sqlserver";

// The server asks for passwords with uppercase, lowercase, number and sign.
const rootPassword = `Mx-${randomBytes(16).toString("hex")}`;
const password = `Mx-${randomBytes(16).toString("hex")}`;
const DATABASE = "prueba";
const SQLCMD = "/opt/mssql-tools18/bin/sqlcmd";

/**
 * The source's SQL Server: the image test brings it up on its network. Bringing it up accepts
 * Microsoft's license of its developer edition (`ACCEPT_EULA`), which only allows testing and
 * developing.
 */
export const servicio = {
  imagen: "mcr.microsoft.com/mssql/server:2022-CU28-GDR1-ubuntu-22.04",
  entorno: { ACCEPT_EULA: "Y", MSSQL_PID: "Developer", MSSQL_SA_PASSWORD: rootPassword },
  listo: [SQLCMD, "-C", "-b", "-S", "localhost", "-U", "sa", "-P", rootPassword, "-Q", "SELECT 1"],
};

/** A table and a read-only account are loaded, and through the API it is tested, saved and read. */
export async function run(ctx) {
  const source = ctx.servicio(connectorId);
  source.exec([SQLCMD, "-C", "-b", "-S", "localhost", "-U", "sa", "-P", rootPassword], {
    input: `
CREATE DATABASE ${DATABASE};
GO
CREATE LOGIN lector WITH PASSWORD = '${password}';
USE ${DATABASE};
CREATE TABLE articulos (id int PRIMARY KEY, nombre nvarchar(40) NOT NULL, precio money NOT NULL);
INSERT INTO articulos (id, nombre, precio) VALUES (1, N'alfa', 922337203685477.5807), (2, N'beta', 0.0001);
CREATE USER lector FOR LOGIN lector;
ALTER ROLE db_datareader ADD MEMBER lector;
GO
`,
  });
  // The source image brings its own certificate: it is encrypted without verifying it.
  const config = {
    host: source.host,
    port: 1433,
    database: DATABASE,
    user: "lector",
    password,
    sslMode: "require",
  };

  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId, config }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);
  assert.equal(tested.json.report.writeAccess, "not_detected", tested.text);

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "SQL Server de prueba", connectorId, config }),
  });
  assert.equal(created.status, 201, created.text);

  const ran = await ctx.api("/queries/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      connectionId: created.json.connection.id,
      text: "SELECT id, nombre, precio FROM articulos ORDER BY id",
    }),
  });
  assert.equal(ran.status, 200, ran.text);
  // Money arrives with all its digits: it is what the driver patch ensures.
  assert.deepEqual(ran.json.rows, [
    [1, "alfa", "922337203685477.5807"],
    [2, "beta", "0.0001"],
  ]);
}
