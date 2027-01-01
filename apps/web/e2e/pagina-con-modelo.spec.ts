/**
 * A page that uses the metrics of a model (task 6 of F5a, ADR 0246): they are chosen in the gallery
 * and in the list of data of the editor, without writing code, and the published page shows the
 * model's figures.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, MODELO, mapa, publicarModelo, publicarVentas } from "./modelos";
import { datum, drawnPage, openTool } from "./page-editor";

test.use({ viewport: { width: 1280, height: 900 } });

const FUENTE = { nombre: "recorrido_pagina_modelo", clave: "clave-inventada-de-pagina-7713" };
const RAIZ = `/w/${ESPACIO.direccion}`;
const PAGINA = "Cifras por tienda";
/** What a chart made by touching calls itself. */
const DETALLE = "Venta por tienda";

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

/** Gives its own name to what separates by store, and publishes the model again. */
async function nombrarCorte(page: Page): Promise<void> {
  await mapa(page).getByRole("button", { name: "tienda", exact: true }).click();
  const nombre = es.models.map.cutName.replace("{name}", "tienda");
  await page.getByRole("textbox", { name: nombre }).fill("Tienda");
  await publicarModelo(page, 2);
}

/** Adds a gallery widget with what it proposes from the model. */
async function agregarDelModelo(page: Page, tipo: string, titulo: string): Promise<void> {
  await openTool(page, es.pages.strip.newChart);
  const agregar = es.pages.gallery.add.replace("{name}", tipo);
  await page.getByRole("button", { name: agregar, exact: true }).click();
  await page.getByRole("textbox", { name: es.pages.gallery.title }).fill(titulo);
  await page
    .getByRole("combobox", { name: es.pages.gallery.source })
    .selectOption({ label: MODELO });
  await page.getByRole("button", { name: es.pages.gallery.confirm }).click();
  const aviso = es.pages.gallery.addedSaved.replace("{name}", titulo);
  await expect(page.getByRole("status").filter({ hasText: aviso })).toBeVisible();
}

test("se arma una página con las medidas de un modelo y se publica", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await armarModelo(page);
  await nombrarCorte(page);

  await page.goto(`${RAIZ}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(PAGINA);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(page.getByRole("heading", { level: 1, name: PAGINA })).toBeVisible();

  await agregarDelModelo(page, "Fila de indicadores", "Totales");
  // The table is made from the list of data, by touching what separates it.
  await datum(page, "Tienda").click();
  await page.getByRole("button", { name: "Tabla", exact: true }).click();
  await expect(drawnPage(page).getByRole("region", { name: DETALLE })).toBeVisible();
  await page.getByRole("button", { name: es.pages.editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: es.pages.editor.saved })).toBeVisible();

  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await page.getByRole("link", { name: es.pages.editor.open }).click();
  // The editor draws the same regions with the same figures: without waiting for the address, what
  // follows would be met in it without having opened the published page.
  await expect(page).toHaveURL(`${RAIZ}/p/cifras-por-tienda`);

  // The total and each store come from the model, with the name they were given.
  const totales = page.getByRole("region", { name: "Totales" });
  await expect(totales).toContainText("Venta");
  await expect(totales).toContainText("450");
  const detalle = page.getByRole("region", { name: DETALLE });
  await expect(detalle.getByRole("columnheader", { name: "Tienda" })).toBeVisible();
  await expect(detalle.getByRole("columnheader", { name: "Venta" })).toBeVisible();
  await expect(detalle.getByRole("row", { name: "Bahía 330" })).toBeVisible();
  await expect(detalle.getByRole("row", { name: "Centro 120" })).toBeVisible();

  // On a phone the page is read without sliding sideways, and each row becomes a card.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(totales).toContainText("450");
  // By its card, not by its text: until the page redraws, the table is still there, and its hidden row
  // that sets the column widths repeats the figure.
  const card = detalle.getByRole("listitem").filter({ hasText: "Bahía" });
  await expect(card).toBeVisible();
  await expect(card.getByText("330", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
