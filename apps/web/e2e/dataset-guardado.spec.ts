import { abrirGuardado, filasPublicadas, prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, cambiarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque } from "./helpers";

/**
 * Un dataset guardado de punta a punta (F4 tarea 3, ADR 0269), con la app construida, el conector
 * de Postgres y el almacén de verdad: se pasa a guardado desde la pantalla, se refresca, la fuente
 * se rompe y se sigue viendo la copia anterior, y se vuelve a en vivo. Las ventas son inventadas.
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

  // En vivo, que es como parte: no hay copia que mostrar.
  await expect(page.getByRole("radio", { name: /^En vivo/ })).toBeChecked();
  await expect(page.getByTestId("saved-copy")).toHaveCount(0);
  await page.getByRole("radio", { name: /^Guardado/ }).check();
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

  // La fuente cambia: se sigue leyendo la copia hasta refrescar.
  await cambiarFuente(FUENTE, "insert into ventas values (4, 40)");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 3, guardado: true });

  // Y ahora la consulta falla: la copia de antes sigue sirviendo, y se dice qué pasó.
  await cambiarFuente(FUENTE, "insert into ventas values (5, 0)");
  await copia.getByRole("button", { name: "Refrescar ahora" }).click();
  const alerta = copia.getByRole("alert");
  await expect(alerta).toContainText("No se pudo refrescar.");
  await expect(alerta).toContainText("Se sigue usando la copia anterior.");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 3, guardado: true });
  // Queda a la vista para quien entre después.
  await abrirGuardado(page, dataset);
  await expect(page.getByTestId("saved-copy")).toContainText("El último refresco falló");
  await expect(page.getByLabel("Tope de filas")).toHaveValue("5");
  await expect(page.getByLabel("Debería estar al día cada")).toHaveValue("6");

  // Arreglada la fuente, el refresco siguiente trae todo y el aviso se va.
  await cambiarFuente(FUENTE, "delete from ventas where total = 0");
  await page.getByRole("button", { name: "Refrescar ahora" }).click();
  await expect(page.getByText("Copia al día.")).toBeVisible();
  await expect(page.getByTestId("saved-copy")).not.toContainText("falló");
  expect(await filasPublicadas(page.request, dataset)).toEqual({ filas: 4, guardado: true });

  // El historial distingue los refrescos de las consultas.
  await page.getByRole("tab", { name: "Ejecuciones" }).click();
  await expect(page.getByText("Refresco de un dataset guardado").first()).toBeVisible();

  // De vuelta a en vivo: la copia se va y se consulta la fuente.
  await page.getByRole("tab", { name: "Guardado" }).click();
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
  await expect(page.getByRole("radio", { name: /^Guardado/ })).toBeDisabled();
  await expect(page.getByRole("alert").filter({ hasText: "user.email" })).toBeVisible();
});
