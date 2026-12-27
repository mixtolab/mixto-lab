// El caso de este conector para la prueba de la imagen del modo servidor
// (`deploy/server/image-connectors.test.mjs`). La prueba construye la imagen real, la levanta y
// le corre a cada conector instalado su caso, que vive aquí, en su carpeta y fuera de `src/`
// (ADR 0087). Sin este archivo la prueba falla y nombra el conector.
//
// Lo que ya prueba tal como viene: que la imagen lleva el conector y la app lo anuncia con su
// manifiesto. Eso es el piso, no el caso entero. Cuando escribas el driver, completa `run` con lo
// que pide la guía (`docs/conectores/guia.md`, "El caso de la imagen"): abrir una conexión de
// verdad y leer algo de la fuente, dentro de la imagen. Si la fuente no corre en la prueba, escribe
// `imagen/fuente-simulada.mjs` (la guía dice cómo).
import assert from "node:assert/strict";

/** El `id` del manifiesto del conector (el de `manifest.ts`). */
export const connectorId = "plantilla";

/**
 * `ctx` (lo arma la prueba de la imagen):
 *   api(ruta, opciones)  llama a la app dentro del espacio de la prueba y devuelve `{ status, text, json }`
 *   db                   un Postgres temporal: `{ host, port, database, user, password }`
 *   psql(sql)            corre SQL en ese Postgres, para sembrar datos
 *   fuenteUrl(id)        dirección de la fuente simulada del conector `id` (si trae `fuente-simulada.mjs`)
 */
export async function run(ctx) {
  // El piso: la imagen lleva el conector y la app lo anuncia.
  const listed = await ctx.api("/connectors");
  assert.equal(listed.status, 200, listed.text);
  const mine = listed.json.connectors.find((connector) => connector.id === connectorId);
  assert.ok(mine, `la imagen no anuncia el conector "${connectorId}"`);

  // TODO(autor): cuando el driver exista, prueba una conexión y lee algo, como en
  // `packages/connector-postgres/imagen/caso.mjs`:
  //   POST /connections/test   con `{ connectorId, config }`, y espera `report.ok === true`
  //   POST /connections        para guardarla
  //   POST /queries/run        (o la carga de un archivo) para leer de la fuente
}
