import es from "../messages/es.json" with { type: "json" };
import { DATA } from "./data-place";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque } from "./helpers";
import { armarModelo, MODELO, mapa, panel, prueba, publicarVentas } from "./modelos";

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

test("modelos en el teléfono: los datos y el editor caben a lo ancho", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await armarModelo(page);
  await sinDesbordeHorizontal(page, "La medida publicada");

  await page.goto(DATA);
  const enlace = page.getByRole("link", { name: MODELO, exact: true });
  await expect(enlace).toBeVisible();
  await sinDesbordeHorizontal(page, "Los datos");

  await enlace.click();
  await page.waitForURL(/\/models\/[0-9a-f-]+$/);
  // What is chosen is tried first, and the map goes under it.
  await expect(mapa(page).getByRole("button", { name: /Venta.*450/ })).toBeVisible();
  await sinDesbordeHorizontal(page, "El mapa");
  await mapa(page)
    .getByRole("button", { name: /Ventas.*filas/ })
    .click();
  await expect(prueba(page).getByRole("row", { name: "2 Bahía 330" })).toBeVisible();
  await sinDesbordeHorizontal(page, "Una tabla con sus filas");
  await page.getByRole("button", { name: es.models.map.list, exact: true }).click();
  await page.getByRole("button", { name: es.models.map.bring, exact: true }).click();
  await expect(panel(page, es.models.map.bring)).toBeVisible();
  await sinDesbordeHorizontal(page, "Traer datos");
  for (const boton of [es.models.map.calendar, es.models.map.history]) {
    await page.getByRole("button", { name: boton, exact: true }).first().click();
    await expect(panel(page, boton)).toBeVisible();
    await sinDesbordeHorizontal(page, boton);
  }
});
