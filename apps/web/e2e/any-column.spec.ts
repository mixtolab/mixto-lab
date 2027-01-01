/**
 * A chart uses any column of a model, also those the model does not declare (ADR 0368): a model that
 * only has its tables is enough to start a page, change how a column is calculated and publish it.
 */

import es from "../messages/es.json" with { type: "json" };
import { DATA_CONTENT_TYPE, encodePart } from "../src/lib/viewer/protocol";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { cerrarTraer, crearModelo, publicarModelo, publicarVentas, traerTabla } from "./modelos";
import { chartStrip, datum, drawnPage, openTool, startingCharts } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

const SOURCE = { nombre: "source_any_column", clave: "made-up-key-of-any-column-01" };
const ROOT = `/w/${ESPACIO.direccion}`;
const { editor, gallery, starting, strip } = es.pages;

test.beforeEach(async () => {
  await resetInstallation();
});

/** A model that only has its table, and an empty page. */
async function openEmptyPage(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await publicarVentas(page, SOURCE);
  await crearModelo(page);
  await traerTabla(page, "Ventas");
  await cerrarTraer(page);
  await publicarModelo(page, 1);
  await page.goto(`${ROOT}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill("Tiendas");
  await page.getByRole("button", { name: es.pages.new.create }).click();
  // Its columns are enough to propose with.
  await expect(startingCharts(page).getByRole("region").first()).toBeVisible();
}

test("a model with nothing declared fills a page, and its readers see the figures", async ({
  page,
}) => {
  await openEmptyPage(page);

  await datum(page, "monto").click();
  await page.getByRole("button", { name: "Barras", exact: true }).click();
  const chart = drawnPage(page).getByRole("region", { name: "monto por tienda" });
  await expect(chart).toContainText("330");
  const places = chartStrip(page, "monto por tienda");
  await places.getByRole("button", { name: "Eje: tienda" }).click();
  await page.keyboard.press("Escape");

  // How it is calculated is changed where any other figure is, and the chart keeps the column.
  await places.getByRole("button", { name: /^Valores: monto/ }).click();
  await page.getByLabel(strip.calculation).selectOption({ label: gallery.agg.max });
  await page.keyboard.press("Escape");
  await expect(chart).toContainText("120");

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();

  // A filter of the page reaches the chart by a column that the model does not declare either.
  await page.getByRole("button", { name: strip.done, exact: true }).click();
  await openTool(page, strip.newChart);
  await page
    .getByRole("button", { name: gallery.add.replace("{name}", "Selector"), exact: true })
    .click();
  await page.getByRole("textbox", { name: gallery.title }).fill("Elegir tienda");
  await page
    .getByRole("combobox", { name: gallery.dataset, exact: true })
    .selectOption({ label: "Ventas" });
  await page
    .getByRole("combobox", { name: new RegExp(`: ${gallery.column}$`) })
    .first()
    .selectOption("tienda");
  await page.getByRole("button", { name: gallery.confirm }).click();
  const added = gallery.addedSaved.replace("{name}", "Elegir tienda");
  await expect(page.getByRole("status").filter({ hasText: added })).toBeVisible();

  await page.getByRole("button", { name: editor.publish, exact: true }).click();
  await page.getByRole("link", { name: editor.open }).click();
  await expect(page).toHaveURL(`${ROOT}/p/tiendas`);
  const published = page.getByRole("region", { name: "monto por tienda" });
  await expect(published).toContainText("Centro");
  await page
    .getByRole("region", { name: "Elegir tienda", exact: true })
    .getByRole("button")
    .first()
    .click();
  await page
    .getByRole("dialog", { name: "Elegir tienda", exact: true })
    .getByRole("button", { name: "Bahía", exact: true })
    .click();
  await expect(published).not.toContainText("Centro");
  await expect(published).toContainText("330");
});

test("what costs to read waits to be chosen, and says so", async ({ page }) => {
  // The answer of a source that charges for each reading, when nobody asked for it (ADR 0359).
  const asked: boolean[] = [];
  await page.route("**/draft/data", async (route) => {
    const body = route.request().postDataJSON() as { widgets: string[]; unasked?: boolean };
    asked.push(body.unasked === true);
    if (body.unasked !== true) return route.fallback();
    const parts = body.widgets.map((widget) =>
      encodePart({ widget, status: "error", code: "conflict", cause: "nothing_kept" }),
    );
    return route.fulfill({ contentType: DATA_CONTENT_TYPE, body: parts.join("") });
  });
  await openEmptyPage(page);
  const ideas = startingCharts(page);
  const waiting = ideas.getByText(starting.unread);
  await expect(waiting.first()).toBeVisible();
  await expect(waiting).toHaveCount(await ideas.getByRole("region").count());
  // It waits, and that is not a failure.
  await expect(ideas.getByText(es.dataStates.error.title)).toHaveCount(0);
  expect(asked.every(Boolean)).toBe(true);

  // Chosen, it is read like any other.
  await ideas.getByRole("region", { name: "Ventas por tienda", exact: true }).click();
  const chart = drawnPage(page).getByRole("region", { name: "Ventas por tienda", exact: true });
  await expect(chart).toContainText("Bahía");
  expect(asked.at(-1)).toBe(false);
});
