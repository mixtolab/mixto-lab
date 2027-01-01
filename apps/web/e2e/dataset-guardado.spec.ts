import { abrirGuardado, filasPublicadas, prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, cambiarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque } from "./helpers";
import { openPanel } from "./table";

/**
 * A saved dataset end to end (F4 task 3, ADR 0269), with the built app, the Postgres connector and
 * the real store: it is switched to saved from the screen, refreshed, the source breaks and the
 * previous copy is still seen, and it goes back to live. The sales are made up.
 */
const FUENTE = { nombre: "recorrido_guardado", clave: "clave-inventada-guardado-3307" };

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 3) as n",
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test("un refresco que falla deja la copia anterior, y la pantalla lo dice", async ({ page }) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, FUENTE, "Ventas guardadas");
  await abrirGuardado(page, dataset);

  // Live, which is how it starts: there is no copy to show.
  await expect(page.getByRole("radio", { name: /^En vivo/ })).toBeChecked();
  await expect(page.getByTestId("saved-copy")).toHaveCount(0);
  await page.getByRole("radio", { name: /^De una copia/ }).check();
  await page.getByLabel("Tope de filas").fill("5");
  await page.getByLabel("Debería estar al día cada").fill("6");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados.")).toBeVisible();
  const copia = page.getByTestId("saved-copy");
  await expect(copia).toContainText("Todavía no hay una copia");

  await copia.getByRole("button", { name: "Refrescar ahora" }).click();
  await expect(copia.getByText("Copia al día.")).toBeVisible();
  await expect(copia.locator("dd").nth(2)).toHaveText("3");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 3, guardado: true });

  // The source changes: the copy keeps being read until refreshing.
  await cambiarFuente(FUENTE, "insert into ventas values (4, 40)");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 3, guardado: true });

  // And now the query fails: the earlier copy keeps serving, and what happened is said.
  await cambiarFuente(FUENTE, "insert into ventas values (5, 0)");
  await copia.getByRole("button", { name: "Refrescar ahora" }).click();
  const alerta = copia.getByRole("alert");
  await expect(alerta).toContainText("No se pudo refrescar.");
  await expect(alerta).toContainText("Se sigue usando la copia anterior.");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 3, guardado: true });
  // It stays in view for whoever comes in afterwards.
  await abrirGuardado(page, dataset);
  await expect(page.getByTestId("saved-copy")).toContainText("El último refresco falló");
  await expect(page.getByLabel("Tope de filas")).toHaveValue("5");
  await expect(page.getByLabel("Debería estar al día cada")).toHaveValue("6");

  // With the source fixed, the next refresh brings everything and the warning goes.
  await cambiarFuente(FUENTE, "delete from ventas where total = 0");
  await page.getByRole("button", { name: "Refrescar ahora" }).click();
  await expect(page.getByText("Copia al día.")).toBeVisible();
  await expect(page.getByTestId("saved-copy")).not.toContainText("falló");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 4, guardado: true });

  // The history tells refreshes apart from queries.
  const history = await openPanel(page, "history");
  await history.getByRole("button", { name: "Lecturas" }).click();
  await expect(page.getByText("Refresco de una tabla guardada").first()).toBeVisible();

  // Back to live: the copy goes and the source is queried.
  await openPanel(page, "reading");
  await page.getByRole("radio", { name: /^En vivo/ }).check();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByTestId("saved-copy")).toHaveCount(0);
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 4, guardado: false });
});

test("si la consulta usa datos de quien mira, la pantalla lo avisa y no deja guardarla", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(
    page,
    FUENTE,
    "Ventas de quien mira",
    `select id, {{user.email}} as quien from ${FUENTE.nombre}.ventas order by id`,
  );
  await abrirGuardado(page, dataset);
  await expect(page.getByRole("radio", { name: /^De una copia/ })).toBeDisabled();
  await expect(page.getByRole("alert").filter({ hasText: "user.email" })).toBeVisible();
});
