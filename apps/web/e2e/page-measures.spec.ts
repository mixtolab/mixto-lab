/**
 * A measure is written beside the page, with what the list gives (ADR 0390): for that page, or for every
 * one that uses its model.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import {
  cerrarTraer,
  crearModelo,
  MODELO,
  publicarModelo,
  publicarVentas,
  traerTabla,
} from "./modelos";
import { chartStrip, dataList, datum, drawnPage } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

const SOURCE = { nombre: "source_page_measures", clave: "made-up-key-of-page-measures-1" };
const ROOT = `/w/${ESPACIO.direccion}`;
const { editor, strip, measure, data } = es.pages;

test.beforeEach(async () => {
  await resetInstallation();
});

async function newPage(page: Page, name: string): Promise<void> {
  await page.goto(`${ROOT}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill(name);
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(datum(page, "monto")).toBeVisible();
}

/** A model that only has its table, and an empty page. */
async function openEmptyPage(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await publicarVentas(page, SOURCE);
  await crearModelo(page);
  await traerTabla(page, "Ventas");
  await cerrarTraer(page);
  await publicarModelo(page, 1);
  await newPage(page, "Tiendas");
}

const card = (page: Page, title: string = measure.new) =>
  page.getByRole("region", { name: title, exact: true });
const formulaOf = (page: Page, title?: string) =>
  card(page, title).getByRole("textbox", { name: measure.formula, exact: true });

/** Writes the amount of each sale, touching the list for its two parts. */
async function writeTouching(page: Page, name: string): Promise<void> {
  await dataList(page).getByRole("button", { name: measure.new, exact: true }).click();
  await card(page).getByRole("textbox", { name: measure.name }).fill(name);
  await datum(page, "monto").click();
  await formulaOf(page).press("End");
  await page.keyboard.type(" / ");
  await datum(page, data.counts).click();
  await expect(formulaOf(page)).toHaveText("SUM([monto]) / COUNTROWS([Ventas])");
}

test("a measure is written touching the list, changed from its chart and read by who opens the page", async ({
  page,
}) => {
  await openEmptyPage(page);
  await writeTouching(page, "Venta media");
  // What it gives with the data of today, before leaving it done.
  await expect(card(page)).toContainText("225");
  await card(page).getByRole("button", { name: measure.create, exact: true }).click();
  await expect(card(page)).toHaveCount(0);

  // It is one more in the list, and it is offered in a chart.
  await expect(datum(page, "Venta media")).toBeVisible();
  await page.getByRole("button", { name: "Barras", exact: true }).click();
  const title = "Venta media por tienda";
  const chart = drawnPage(page).getByRole("region", { name: title });
  await expect(chart).toContainText("Centro");
  const before = await chart.textContent();

  await chartStrip(page, title)
    .getByRole("button", { name: /^Valores: Venta media/ })
    .click();
  await page.getByRole("button", { name: strip.changeMeasure, exact: true }).click();
  const change = measure.edit.replace("{name}", "Venta media");
  // While something uses it, it is not removed, and it says what does.
  await expect(card(page, change)).toContainText(measure.usedBy.replace("{names}", title));
  await expect(card(page, change).getByRole("button", { name: measure.remove })).toHaveCount(0);
  await formulaOf(page, change).press("End");
  await page.keyboard.type(" * 1000");
  await expect(card(page, change)).toContainText("225.000");
  await card(page, change).getByRole("button", { name: measure.done, exact: true }).click();
  await expect.poll(() => chart.textContent()).not.toBe(before);

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.getByRole("button", { name: editor.publish, exact: true }).click();
  await page.getByRole("link", { name: editor.open }).click();
  await expect(page).toHaveURL(`${ROOT}/p/tiendas`);
  await expect(page.getByRole("region", { name: title })).toContainText(".000");

  // It is only of that page.
  await newPage(page, "Otra");
  await expect(datum(page, "Venta media")).toHaveCount(0);
});

test("a wrong formula says why, and Escape keeps what was written", async ({ page }) => {
  await openEmptyPage(page);
  await dataList(page).getByRole("button", { name: measure.new, exact: true }).click();
  await formulaOf(page).click();
  await page.keyboard.type("SUM([monto]) / [monto]");
  await page.keyboard.press("Escape");
  await expect(card(page)).toContainText(measure.problems.mixed_levels);
  await card(page).getByRole("textbox", { name: measure.name }).fill("A medias");
  await expect(card(page).getByRole("button", { name: measure.create })).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await dataList(page).getByRole("button", { name: measure.new, exact: true }).click();
  await expect(formulaOf(page)).toHaveText("SUM([monto]) / [monto]");
  await card(page).getByRole("button", { name: measure.cancel, exact: true }).click();
  await dataList(page).getByRole("button", { name: measure.new, exact: true }).click();
  await expect(card(page).getByRole("textbox", { name: measure.name })).toHaveValue("");
});

/** A chart of a measure of the page, and the measure left in the model from its card. */
async function leaveForEveryPage(page: Page) {
  await openEmptyPage(page);
  await writeTouching(page, "Venta media");
  await card(page).getByRole("button", { name: measure.create, exact: true }).click();
  await page.getByRole("button", { name: "Barras", exact: true }).click();
  const chart = drawnPage(page).getByRole("region", { name: "Venta media por tienda" });
  await expect(chart).toContainText("Centro");
  await page.getByRole("button", { name: strip.done, exact: true }).click();

  await datum(page, "Venta media").hover();
  await dataList(page)
    .getByRole("button", { name: data.about.replace("{name}", "Venta media"), exact: true })
    .click();
  await page.getByRole("button", { name: measure.change, exact: true }).click();
  const change = measure.edit.replace("{name}", "Venta media");
  await card(page, change).getByText(measure.scopes.model, { exact: true }).click();
  await expect(card(page, change)).toContainText(measure.publishes.replace("{model}", MODELO));
  return {
    chart,
    leave: async () => {
      await card(page, change).getByRole("button", { name: measure.toAll, exact: true }).click();
      await expect(card(page, change)).toHaveCount(0);
    },
  };
}
const save = (page: Page) => page.getByRole("button", { name: editor.save, exact: true }).click();
const saved = (page: Page) => page.getByRole("status").filter({ hasText: editor.saved });

test("left for every page, another one offers it and the model has it", async ({ page }) => {
  const { chart, leave } = await leaveForEveryPage(page);
  await leave();
  // The chart goes on with the one of the model.
  await expect(chart).toContainText("Centro");
  await save(page);
  await expect(saved(page)).toBeVisible();

  await newPage(page, "Otra");
  await expect(datum(page, "Venta media")).toBeVisible();
});

test("saved as soon as it is left for every page, it stays saved", async ({ page }) => {
  const { chart, leave } = await leaveForEveryPage(page);
  // What the page can use takes its time to be read again.
  let letGo = () => {};
  const held = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  let asked = 0;
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      asked += 1;
      await held;
      await route.continue();
    },
  );
  await leave();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect(datum(page, "Venta media")).toBeVisible();
  const saving = page.waitForRequest(
    (request) => request.method() === "POST" && /\/pages\/[^/]+\/versions$/.test(request.url()),
  );
  await save(page);
  const { document } = (await saving).postDataJSON();
  expect(document.measures).toEqual({});
  await expect(saved(page)).toBeVisible();

  // And the map has it between its table and the chart, with its figure.
  const view = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await view(editor.viewModel);
  await expect(
    page.getByRole("button", { name: /^Venta media\b.*225/ }).filter({ visible: true }),
  ).toHaveCount(2);
  await view(editor.viewPreview);

  letGo();
  await expect(chart).toContainText("Centro");
  await expect(saved(page)).toBeVisible();
  await expect(page.getByText(editor.unsaved, { exact: true })).toHaveCount(0);
});

test("on a phone, the formula, the list and what finishes it are in sight at once", async ({
  page,
}) => {
  await openEmptyPage(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: data.label, exact: true }).last().click();
  await writeTouching(page, "Venta media");
  await expect(datum(page, "monto")).toBeInViewport();
  await expect(formulaOf(page)).toBeInViewport();
  const create = card(page).getByRole("button", { name: measure.create, exact: true });
  await expect(create).toBeInViewport({ ratio: 1 });
  await create.click();
  await expect(card(page)).toHaveCount(0);
});
