/**
 * What each column brings and where each figure comes from, in the editor of a page (ADR 0371): the
 * list says it beside each row, its charts are marked, and the map leads from the table to the chart.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, mapa, publicarVentas } from "./modelos";
import { chartStrip, dataList, datum, drawnPage, startingCharts } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const SOURCE = { nombre: "source_page_origin", clave: "made-up-key-of-page-origin-01" };
const ROOT = `/w/${ESPACIO.direccion}`;
const { origin, editor, data } = es.pages;
const CHART = "Venta por tienda";

async function newPage(page: Page, name: string): Promise<void> {
  await page.goto(`${ROOT}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(name);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(startingCharts(page)).toBeVisible();
}
/** The whole chart is clicked. */
const useIdea = (page: Page, name: string) =>
  startingCharts(page)
    .getByRole("region", { name, exact: true })
    .click({ position: { x: 24, y: 16 } });
const see = (page: Page, view: string) =>
  page.getByRole("button", { name: view, exact: true }).click();
/** What is chosen of the map, over it. */
const chosen = (page: Page) => page.getByRole("region", { name: origin.label, exact: true });
const inMap = (page: Page, name: string) =>
  mapa(page).getByRole("button", { name: new RegExp(`^${name}( |$)`) });
const about = (page: Page, name: string) =>
  dataList(page).getByRole("button", { name: data.about.replace("{name}", name), exact: true });
const back = (page: Page, name: string) =>
  chosen(page).getByRole("button", { name: origin.back.replace("{name}", name), exact: true });

test("the list says what each piece brings, and the map where each figure comes from", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, SOURCE);
  await armarModelo(page);
  await newPage(page, "Tiendas");

  // Beside each row, what it brings: the figure of a measure, and the range or how many of a column.
  await expect(datum(page, "Venta")).toContainText("450");
  await expect(datum(page, "monto")).toContainText("120 a 330");
  await expect(datum(page, "tienda")).toContainText(data.brings.allDistinct);
  await expect(dataList(page)).toContainText("2 filas");

  await useIdea(page, CHART);
  await expect(chartStrip(page, CHART)).toBeVisible();
  await see(page, editor.save);
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();

  // Looking at a piece of data marks the charts that use it, also through a measure.
  const marked = drawnPage(page).locator("[data-uses]");
  await datum(page, "monto").hover();
  await expect(marked).toHaveCount(1);
  await datum(page, "id").hover();
  await expect(marked).toHaveCount(0);

  // Saving does not take away what was known: it stays while it is read again.
  await expect(datum(page, "monto")).toContainText("120 a 330");

  // The map opens with the chosen chart, and what it is made of is lit.
  await see(page, editor.viewModel);
  await expect(chosen(page)).toContainText(CHART);
  await expect(chosen(page)).toContainText("Usa Venta y tienda");
  await expect(inMap(page, CHART)).toHaveAttribute("aria-pressed", "true");
  await expect(inMap(page, "Venta").first()).toContainText("450");

  await inMap(page, "Venta").first().click();
  await expect(chosen(page)).toContainText("Suma de monto, en Ventas");
  await expect(chosen(page)).toContainText("450");
  await expect(chosen(page).getByRole("link")).toHaveAttribute(
    "href",
    /\/models\/[0-9a-f-]+\?measure=/,
  );

  // Here a row of the list is chosen on the map: nothing is added to the page.
  await datum(page, "monto").click();
  await expect(datum(page, "monto")).toHaveAttribute("aria-pressed", "true");
  await expect(inMap(page, "monto")).toHaveAttribute("aria-pressed", "true");
  await expect(chosen(page)).toContainText("120 a 330");
  await expect(page.getByRole("button", { name: editor.save, exact: true })).toBeDisabled();

  await back(page, CHART).click();
  await expect(chartStrip(page, CHART)).toBeVisible();
  await expect(drawnPage(page).locator("[data-mx-cell]")).toHaveCount(1);

  // The card of a piece of data leads to the same place.
  await datum(page, "tienda").hover();
  await about(page, "tienda").click();
  await expect(page.getByRole("dialog")).toContainText(data.brings.allDistinct);
  await page.getByRole("button", { name: data.cards.origin, exact: true }).click();
  await expect(inMap(page, "tienda")).toHaveAttribute("aria-pressed", "true");

  // Nothing stays marked, and the map opens again with the chosen chart.
  await see(page, editor.viewPreview);
  await expect(chartStrip(page, CHART)).toBeVisible();
  await page.mouse.move(700, 4);
  await expect(marked).toHaveCount(0);
  await see(page, editor.viewModel);
  await expect(chosen(page)).toContainText("Usa Venta y tienda");

  // Another page of the same model says where else its data is seen.
  await newPage(page, "Vacía");
  await see(page, editor.viewModel);
  await expect(mapa(page)).toContainText(origin.noCharts);
  await expect(
    mapa(page).getByRole("region", { name: origin.alsoIn }).getByRole("link", { name: "Tiendas" }),
  ).toBeVisible();
});

test("without a model, the map goes from the table to the chart", async ({ page }) => {
  await completarPrimerArranque(page);
  await publicarVentas(page, SOURCE);
  await newPage(page, "Tiendas");
  await useIdea(page, "tienda");
  await datum(page, "monto").click();
  await see(page, editor.viewModel);
  await expect(chosen(page)).toContainText("Usa tienda y monto");
  await expect(mapa(page).getByRole("article", { name: "Ventas" })).toContainText("2 filas");
  await expect(mapa(page)).not.toContainText(es.models.map.measures);
  await inMap(page, "tienda").first().click();
  await expect(chosen(page)).toContainText(data.brings.allDistinct);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the map is read from the chart to its table, and fits", async ({ page }) => {
    await completarPrimerArranque(page);
    await publicarVentas(page, SOURCE);
    await armarModelo(page);
    await newPage(page, "Tiendas");
    await useIdea(page, CHART);
    await see(page, editor.viewModel);
    await inMap(page, "Venta").first().click();
    await expect(chosen(page)).toContainText("450");
    const [wide, seen] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ]);
    expect(wide).toBeLessThanOrEqual(seen ?? 0);
    const top = async (name: string) =>
      (await mapa(page).getByRole("region", { name, exact: true }).first().boundingBox())?.y ?? 0;
    expect(await top(origin.thisPage)).toBeLessThan(await top(es.models.map.measures));
    expect(await top(es.models.map.measures)).toBeLessThan(await top(es.models.map.tables));
    // The list comes up under what it chooses, and does not cover what is said of it.
    await page.getByRole("button", { name: data.label, exact: true }).click();
    await datum(page, "monto").click();
    await expect(chosen(page)).toContainText("120 a 330");
    const listTop = (await dataList(page).boundingBox())?.y ?? 0;
    await expect
      .poll(async () => {
        const box = await inMap(page, "monto").boundingBox();
        return box !== null && box.y > 0 && box.y + box.height < listTop;
      })
      .toBe(true);
    await back(page, CHART).click();
    await expect(drawnPage(page)).toBeVisible();
  });
});
