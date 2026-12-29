// This connector's case for the server mode image test (`deploy/server/image-connectors.test.mjs`).
// The test builds the real image, brings it up and runs each installed connector's case, which
// lives here, in its folder and outside `src/` (ADR 0087). Without this file the test fails and
// names the connector.
//
// What it already tests as it comes: that the image carries the connector and the app announces it
// with its manifest. That is the floor, not the whole case. When you write the driver, complete
// `run` with what the guide asks (`docs/connectors/guide.md`, "The image case"): opening a real
// connection and reading something from the source, inside the image. If the source does not run in
// the test, write `imagen/fuente-simulada.mjs` (the guide says how).
import assert from "node:assert/strict";

/** The `id` of the connector manifest (that of `manifest.ts`). */
export const connectorId = "plantilla";

/**
 * `ctx` (the image test builds it): api(path, options) calls the app inside the test workspace and returns
 * `{ status, text, json }` db a temporary Postgres: `{ host, port, database, user, password }` psql(sql)
 * runs SQL on that Postgres, to seed data fuenteUrl(id) address of the fake source of connector `id` (if it
 * brings `fuente-simulada.mjs`)
 */
export async function run(ctx) {
  // The floor: the image carries the connector and the app announces it.
  const listed = await ctx.api("/connectors");
  assert.equal(listed.status, 200, listed.text);
  const mine = listed.json.connectors.find((connector) => connector.id === connectorId);
  assert.ok(mine, `la imagen no anuncia el conector "${connectorId}"`);

  // TODO(autor): when the driver exists, test a connection and read something, as in
  // `packages/connector-postgres/imagen/caso.mjs`:
  //   POST /connections/test   with `{ connectorId, config }`, and expect `report.ok === true`
  //   POST /connections        to save it
  //   POST /queries/run        (or the load of a file) to read from the source
}
