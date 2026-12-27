// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`). Corre dentro de la imagen real: comprueba que
// el conector carga, abre una conexión y lee de su fuente con lo que la imagen instaló (`pg` y
// `pg-cursor` incluidos). Qué tiene que probar un caso: `docs/conectores/guia.md`, "El caso de la imagen".
import assert from "node:assert/strict";

/** El `id` del manifiesto del conector. */
export const connectorId = "postgres";

/**
 * `ctx` (lo arma la prueba de la imagen):
 *   api(ruta, opciones)  llama a la app dentro del espacio de la prueba y devuelve `{ status, text, json }`
 *   db                   un Postgres temporal: `{ host, port, database, user, password }`
 *   psql(sql)            corre SQL en ese Postgres, para sembrar datos
 *   fuenteUrl(id)        dirección de la fuente simulada del conector `id` (solo si trae `fuente-simulada.mjs`)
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
    // La cuenta de `ctx.db` es superusuaria, y con una así el conector no consulta (ADR 0234).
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

  // Ejecutar una consulta real ejercita `open()` y `pg-cursor` dentro de la imagen.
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
