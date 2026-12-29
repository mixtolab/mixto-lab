// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`). Corre dentro de la imagen real: comprueba que
// el conector carga, abre una conexión cifrada y lee de un MySQL de verdad con lo que la imagen
// instaló (`mysql2` incluido). Qué tiene que probar un caso: `docs/connectors/guide.md`.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

/** El `id` del manifiesto del conector. */
export const connectorId = "mysql";

const rootPassword = randomBytes(16).toString("hex");
const password = randomBytes(16).toString("hex");
export const DATABASE = "prueba";

/** El MySQL de la fuente: la prueba de la imagen lo levanta en su red. */
export const servicio = {
  imagen: "mysql:8.4",
  entorno: { MYSQL_ROOT_PASSWORD: rootPassword, MYSQL_DATABASE: DATABASE },
  // Por TCP: mientras la imagen prepara la base solo atiende por el socket local.
  listo: ["mysql", "-h", "127.0.0.1", "-uroot", `-p${rootPassword}`, "-e", "SELECT 1"],
};

/**
 * Lo mismo para los dos tipos de conexión del paquete: con el cliente `mysql` de la fuente se
 * carga una tabla y una cuenta que solo lee, y por la API de la app se prueba, se guarda y se lee.
 * `caso-mariadb.mjs` lo corre contra un MariaDB.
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
    // La imagen de MySQL trae un certificado propio: se cifra sin verificarlo.
    sslMode: "require",
    nombre: "MySQL de prueba",
  });
