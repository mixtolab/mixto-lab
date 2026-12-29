// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`).
// It runs inside the real image: it checks that the connector loads, opens a connection and reads
// from its source with what the image installed (`pg` and `pg-cursor` included). What a case has to
// test: `docs/connectors/guide.md`, "The image case".
import assert from "node:assert/strict";

/** The `id` of the connector manifest. */
export const connectorId = "postgres";

/**
 * `ctx` (the image test builds it): api(path, options) calls the app inside the test workspace and returns
 * `{ status, text, json }` db a temporary Postgres: `{ host, port, database, user, password }` psql(sql) runs
 * SQL on that Postgres, to seed data fuenteUrl(id) address of the fake source of connector `id` (only if it
 * brings `fuente-simulada.mjs`)
 */
export async function run(ctx) {
  await ctx.psql(`
    CREATE TABLE public.articulos (id integer PRIMARY KEY, nombre text NOT NULL);
    INSERT INTO public.articulos (id, nombre) VALUES (1, 'alfa'), (2, 'beta');
    CREATE ROLE imagen_lectora LOGIN PASSWORD 'clave-inventada-de-lectura';
    GRANT SELECT ON public.articulos TO imagen_lectora;
  `);
  const config = {
    host: ctx.db.host,
    port: ctx.db.port,
    database: ctx.db.database,
    // The `ctx.db` account is a superuser, and with one like that the connector does not query (ADR
    // 0234).
    user: "imagen_lectora",
    password: "clave-inventada-de-lectura",
    sslMode: "disable",
  };

  const tested = await ctx.api("/connections/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connectorId, config }),
  });
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.json.report.ok, true, tested.text);

  const created = await ctx.api("/connections", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Postgres de prueba", connectorId, config }),
  });
  assert.equal(created.status, 201, created.text);

  // Running a real query exercises `open()` and `pg-cursor` inside the image.
  const ran = await ctx.api("/queries/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      connectionId: created.json.connection.id,
      text: "SELECT id, nombre FROM public.articulos ORDER BY id",
    }),
  });
  assert.equal(ran.status, 200, ran.text);
  assert.deepEqual(ran.json.rows, [
    [1, "alfa"],
    [2, "beta"],
  ]);
}
