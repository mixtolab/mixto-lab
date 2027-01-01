import es from "../messages/es.json" with { type: "json" };
import { block, openData, tableIn } from "./data-place";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, elegirOpcion } from "./helpers";
import {
  armarModelo,
  cerrarTraer,
  crearModelo,
  DESCRIPCION,
  MODELO,
  mapa,
  panel,
  prueba,
  publicarLocales,
  publicarModelo,
  publicarVentas,
  traerTabla,
} from "./modelos";

const FUENTE = { nombre: "recorrido_modelos", clave: "clave-inventada-de-modelos-5521" };
const textos = es.models;

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

test("modelos: traer una tabla, definir una medida, publicar y volver a abrirlo", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);

  // It is made where the data is, that has only a table yet.
  await openData(page);
  await expect(tableIn(block(page), "Ventas")).toBeVisible();

  await armarModelo(page);

  // What was published stays: it is with its figure and its table, and the editor opens it again.
  await openData(page);
  const suyo = block(page, MODELO);
  await expect(suyo.getByRole("link", { name: /Venta.*450/ })).toBeVisible();
  await expect(tableIn(suyo, "Ventas")).toBeVisible();
  await expect(block(page)).toHaveCount(0);
  await suyo.getByRole("link", { name: MODELO, exact: true }).click();
  await page.waitForURL(/\/models\/[0-9a-f-]+$/);
  // Its figure is on the map, and it is tried by what separates it without asking for anything.
  await expect(mapa(page).getByRole("button", { name: /Venta.*450/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Venta", exact: true })).toContainText(
    "Suma de monto, en Ventas",
  );
  await expect(prueba(page).getByRole("button", { name: "tienda", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(prueba(page)).toContainText("450");
  await page.getByRole("button", { name: textos.map.edit, exact: true }).click();
  const medida = panel(page, textos.map.editMeasure);
  await expect(medida.getByLabel(textos.measures.description)).toHaveValue(DESCRIPCION);
});

test("el mapa: unir dos tablas viendo qué calza, medir con un toque y deshacer", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await publicarVentas(page, FUENTE);
  await publicarLocales(page, conexion);
  await crearModelo(page);

  // With the first table, what could be measured in it is offered with its figures.
  await traerTabla(page, "Ventas");
  const oferta = prueba(page).getByRole("button", { name: /^Suma de monto/ });
  await expect(oferta).toContainText("450");
  await traerTabla(page, "Locales");
  await cerrarTraer(page);

  // Their columns are not called the same: they are chosen, and it is seen what does not match.
  const ventas = mapa(page).getByRole("article", { name: "Ventas", exact: true });
  await ventas.getByRole("button", { name: /Ventas/ }).click();
  await page.getByRole("button", { name: textos.map.joinWith, exact: true }).click();
  const unir = panel(page, textos.map.joinTables);
  await elegirOpcion(unir.getByLabel("Columna de Ventas", { exact: true }), "tienda");
  await elegirOpcion(unir.getByLabel("Columna de Locales", { exact: true }), "local");
  await expect(prueba(page)).toContainText("Calzan 1 de 2 filas");
  await expect(prueba(page).getByRole("row", { name: /Bahía/ })).toContainText(
    "no está en Locales",
  );
  await unir.getByRole("button", { name: textos.map.joinNow, exact: true }).click();
  const union = mapa(page).getByRole("button", { name: "Unión de Ventas con Locales" }).first();
  await expect(union).toHaveAttribute("aria-pressed", "true");

  // One touch leaves the measure in the model, and it can be separated by the other table.
  await mapa(page).getByRole("button", { name: textos.map.seeOffers }).click();
  await oferta.click();
  await expect(mapa(page).getByRole("button", { name: /Suma de monto.*450/ })).toBeVisible();
  await prueba(page).getByRole("button", { name: "zona", exact: true }).click();
  await expect(prueba(page).getByText("Interior")).toBeAttached();

  // Without the join there is no way to the other table: it is no longer offered. It is undone.
  await union.click();
  await page.getByRole("button", { name: textos.map.separate, exact: true }).click();
  await mapa(page)
    .getByRole("button", { name: /Suma de monto/ })
    .click();
  await expect(prueba(page).getByRole("button", { name: "zona", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: es.pages.editor.undo, exact: true }).first().click();
  await expect(prueba(page).getByRole("button", { name: "zona", exact: true })).toBeVisible();

  await publicarModelo(page, 1);
  // Vouching for a measure asks for what it is.
  await page.getByRole("button", { name: textos.map.verify, exact: true }).click();
  await expect(page.getByText(textos.map.verifyDescription)).toBeVisible();
  const medida = panel(page, textos.map.editMeasure);
  await medida.getByLabel(textos.measures.description).fill("Todo lo vendido.");
  await medida.getByRole("button", { name: textos.measures.done, exact: true }).click();
  await publicarModelo(page, 2);
  await page.getByRole("button", { name: textos.map.verify, exact: true }).click();
  await expect(page.getByRole("button", { name: textos.map.unverify })).toBeVisible();

  // The history goes back to how it was.
  await page.getByRole("button", { name: textos.map.history, exact: true }).first().click();
  const historia = panel(page, textos.map.history);
  await expect(historia.getByRole("listitem")).toHaveCount(2);
  await historia.getByRole("button", { name: textos.versions.publish, exact: true }).click();
  await expect(page.getByText(textos.editor.publishedNow.replace("{number}", "1"))).toBeVisible();
});
