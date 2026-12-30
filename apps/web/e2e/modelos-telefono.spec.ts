import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, MODELO, publicarVentas } from "./modelos";

/** On a phone (390×844), neither the list nor the editor of a model widens the page. */
const FUENTE = { nombre: "recorrido_modelos_telefono", clave: "clave-inventada-de-modelos-6632" };

test.use({ viewport: { width: 390, height: 844 } });

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

async function sinDesbordeHorizontal(page: Page, pantalla: string): Promise<void> {
  const medidas = await page.evaluate(() => ({
    documento: document.documentElement.scrollWidth,
    ventana: window.innerWidth,
  }));
  expect(
    medidas.documento,
    `${pantalla}: el documento mide ${medidas.documento} px en una ventana de ${medidas.ventana} px`,
  ).toBeLessThanOrEqual(medidas.ventana);
}

test("modelos en el teléfono: la lista y el editor caben a lo ancho", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await armarModelo(page);
  await sinDesbordeHorizontal(page, "Métricas");

  await page.goto(`/w/${ESPACIO.direccion}/models`);
  const enlace = page.getByRole("link", { name: MODELO, exact: true });
  await expect(enlace).toBeVisible();
  await sinDesbordeHorizontal(page, "La lista de modelos");

  await enlace.click();
  await page.waitForURL(/\/models\/[0-9a-f-]+$/);
  for (const pestana of ["Datos", "Uniones", "Cortes", "Métricas", "Calendario", "Versiones"]) {
    await page.getByRole("tab", { name: pestana, exact: true }).click();
    await sinDesbordeHorizontal(page, pestana);
  }
});
