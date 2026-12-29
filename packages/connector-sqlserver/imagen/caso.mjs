// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`). Corre dentro de la imagen real: comprueba que
// el conector carga, abre una conexión cifrada y lee de un SQL Server de verdad con lo que la imagen
// instaló (`tedious` con su parche incluido). Qué tiene que probar un caso: `docs/connectors/guide.md`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** El `id` del manifiesto del conector. */
export const connectorId = "sqlserver";

// El servidor pide contraseñas con mayúscula, minúscula, número y signo.
const rootPassword = `Mx-${randomBytes(16).toString("hex")}`;
const password = `Mx-${randomBytes(16).toString("hex")}`;
const DATABASE = "prueba";
const SQLCMD = "/opt/mssql-tools18/bin/sqlcmd";

/**
 * El SQL Server de la fuente: la prueba de la imagen lo levanta en su red. Levantarlo acepta la
 * licencia de Microsoft de su edición de desarrollo (`ACCEPT_EULA`), que solo permite probar y
 * desarrollar.
 */
export const servicio = {
  imagen: "mcr.microsoft.com/mssql/server:2022-CU28-GDR1-ubuntu-22.04",
  entorno: { ACCEPT_EULA: "Y", MSSQL_PID: "Developer", MSSQL_SA_PASSWORD: rootPassword },
  listo: [SQLCMD, "-C", "-b", "-S", "localhost", "-U", "sa", "-P", rootPassword, "-Q", "SELECT 1"],
};

/** Se carga una tabla y una cuenta que solo lee, y por la API se prueba, se guarda y se lee. */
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
  // La imagen de la fuente trae un certificado propio: se cifra sin verificarlo.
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
  // El dinero llega con todas sus cifras: es lo que asegura el parche del controlador.
  assert.deepEqual(ran.json.rows, [
    [1, "alfa", "922337203685477.5807"],
    [2, "beta", "0.0001"],
  ]);
}
