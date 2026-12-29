import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, DESCRIPCION, MODELO, publicarVentas } from "./modelos";

const FUENTE = { nombre: "recorrido_modelos", clave: "clave-inventada-de-modelos-5521" };

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

test("modelos: crear desde un dataset, definir una métrica, publicar y volver a abrirlo", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);

  // The section is in the navigation and starts empty.
  await page.getByRole("link", { name: "Modelos", exact: true }).first().click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}/models`);
  await expect(page.getByText("Todavía no hay modelos.")).toBeVisible();

  await armarModelo(page);

  // What was published stays: the list says so and the editor opens it again with its metric.
  await page.goto(`/w/${ESPACIO.direccion}/models`);
  const fila = page.getByRole("row").filter({ hasText: MODELO });
  await expect(fila).toContainText("Versión 1");
  await fila.getByRole("link", { name: MODELO, exact: true }).click();
  await page.waitForURL(/\/models\/[0-9a-f-]+$/);
  await page.getByRole("tab", { name: "Métricas", exact: true }).click();
  const metricas = page.getByRole("table", { name: "Métricas" });
  await expect(metricas).toContainText("Venta");
  await expect(metricas).toContainText(DESCRIPCION);
  await expect(metricas).toContainText("Sumar · Ventas · monto");
});
