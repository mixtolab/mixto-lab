/**
 * Una página que usa las métricas de un modelo (tarea 6 de F5a, ADR 0246): se eligen en la galería
 * del editor, sin escribir código, y la página publicada muestra las cifras del modelo.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, MODELO, publicarVentas } from "./modelos";

test.use({ viewport: { width: 1280, height: 900 } });

const FUENTE = { nombre: "recorrido_pagina_modelo", clave: "clave-inventada-de-pagina-7713" };
const RAIZ = `/w/${ESPACIO.direccion}`;
const PAGINA = "Cifras por tienda";

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

/** Suma el corte «Tienda» al modelo ya armado y lo publica de nuevo. */
async function agregarCorte(page: Page): Promise<void> {
  await page.getByRole("tab", { name: es.models.editor.tabCuts, exact: true }).click();
  await page.getByLabel(es.models.cuts.table, { exact: true }).selectOption({ label: "Ventas" });
  await page.getByLabel(es.models.cuts.column, { exact: true }).selectOption({ label: "tienda" });
  await page.getByLabel(es.models.cuts.label, { exact: true }).fill("Tienda");
  await page.getByRole("button", { name: es.models.cuts.addButton, exact: true }).click();
  await page.getByRole("button", { name: es.models.editor.publish, exact: true }).click();
  const publicada = es.models.editor.publishedNow.replace("{number}", "2");
  await expect(page.getByText(publicada)).toBeVisible();
}

/** Agrega un widget de la galería con lo que ella propone del modelo. */
async function agregarDelModelo(page: Page, tipo: string, titulo: string): Promise<void> {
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

test("se arma una página con las métricas de un modelo y se publica", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await armarModelo(page);
  await agregarCorte(page);

  await page.goto(`${RAIZ}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(PAGINA);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(page.getByRole("heading", { level: 1, name: PAGINA })).toBeVisible();

  await agregarDelModelo(page, "Fila de indicadores", "Totales");
  await agregarDelModelo(page, "Tabla", "Por tienda");

  await page.getByRole("button", { name: es.pages.editor.publish, exact: true }).click();
  await page.getByRole("link", { name: es.pages.editor.open }).click();
  // El editor dibuja las mismas regiones con las mismas cifras: sin esperar la dirección, lo que
  // sigue se cumpliría en él sin haber abierto la página publicada.
  await expect(page).toHaveURL(`${RAIZ}/p/cifras-por-tienda`);

  // El total y cada tienda salen del modelo, con el nombre que se les puso.
  const totales = page.getByRole("region", { name: "Totales" });
  await expect(totales).toContainText("Venta");
  await expect(totales).toContainText("450");
  const detalle = page.getByRole("region", { name: "Por tienda" });
  await expect(detalle.getByRole("columnheader", { name: "Tienda" })).toBeVisible();
  await expect(detalle.getByRole("columnheader", { name: "Venta" })).toBeVisible();
  await expect(detalle.getByRole("row", { name: "Bahía 330" })).toBeVisible();
  await expect(detalle.getByRole("row", { name: "Centro 120" })).toBeVisible();

  // En un teléfono la página se lee sin correrse de lado, y cada fila pasa a ser una tarjeta.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(totales).toContainText("450");
  // By its card, not by its text: until the page redraws, the table is still there, and its hidden row
  // that sets the column widths repeats the figure.
  const card = detalle.getByRole("listitem").filter({ hasText: "Bahía" });
  await expect(card).toBeVisible();
  await expect(card.getByText("330", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
