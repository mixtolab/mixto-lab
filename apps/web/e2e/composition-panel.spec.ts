/**
 * The donut, the treemap and the heatmap are configured on the page (ADR 0354): what is chosen is
 * seen at once, it stays when it is saved, and nothing is written in code.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { chartLook, openTool } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const editor = es.pages.editor;

const box = (x: number) => ({ x, y: 0, w: 4, h: 4 });
const widget = (id: string, type: string, title: string, x: number, data: object) => ({
  id,
  type,
  typeVersion: 1,
  title,
  layout: { phone: box(x), tablet: box(x), desktop: box(x) },
  options: {},
  data: { dataset: "ventas", params: {}, ...data },
});
const sales = { name: "venta", agg: "sum", field: "venta" };
const byRegion = {
  shape: { groupBy: ["region"], measures: [sales] },
  slots: { category: ["region"], value: ["venta"] },
};

async function open(page: Page) {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "parts", [
    widget("donut", "donut", "Share", 0, byRegion),
    widget("treemap", "treemap", "Areas", 4, byRegion),
    widget("heatmap", "heatmap", "Crossing", 8, {
      shape: { groupBy: ["region", "dia"], measures: [sales] },
      slots: { x: ["region"], y: ["dia"], value: ["venta"] },
    }),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const preview = page.getByRole("region", { name: editor.previewLabel });
  const configure = async (title: string, type: string) => {
    await page
      .getByRole("button", { name: es.viewer.configure.replace("{name}", title) })
      .press("Enter");
    await openTool(page, es.pages.strip.look);
    const panel = chartLook(page, type);
    await expect(panel).toBeVisible();
    return panel;
  };
  const chart = (title: string) => preview.getByRole("region", { name: title, exact: true });
  return { configure, chart };
}

test("the parts of a total and a crossing are configured on the page", async ({ page }) => {
  const { configure, chart } = await open(page);

  const donut = chart("Share");
  let panel = await configure("Share", "Dona");
  const unfold = (section: string) =>
    panel.getByRole("button", { name: section, exact: true }).click();
  await unfold("Total");
  const name = panel.getByRole("textbox", { name: "Nombre", exact: true });
  await name.fill("Ventas");
  await expect(donut.getByText("Ventas", { exact: true })).toBeVisible();
  // Emptied, it says «Total» again.
  await name.fill("");
  await expect(donut.getByText("Total", { exact: true })).toBeVisible();
  await name.fill("Ventas");
  // One made before keeps its colors, its columns and nothing said above.
  const parts = donut.getByRole("table");
  await expect(parts.getByRole("row").nth(1)).toContainText("%");
  await expect(donut.getByText("Hacen la mitad")).toHaveCount(0);
  await unfold("Lo que se dice arriba");
  await panel.getByRole("button", { name: "Agregar cifra", exact: true }).click();
  await expect(donut.getByText("La mayor", { exact: true })).toBeVisible();
  // Without a middle, the whole is the first thing said above.
  await unfold("Forma");
  const shape = panel.getByRole("combobox", { name: "Forma" });
  await shape.selectOption({ label: "Entera" });
  await expect(donut.locator('[data-hoop="pie"]')).toBeVisible();
  await expect(donut.getByText("Ventas", { exact: true })).toBeVisible();
  await shape.selectOption({ label: "Anillo" });
  await expect(donut.locator('[data-hoop="donut"]')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("donut.png") });
  await unfold("Tabla");
  await panel.getByLabel("Mostrar la tabla", { exact: true }).click();
  await expect(parts).toHaveCount(0);
  // Without it each part is in the hoop itself: it is heard whole, and the keyboard chooses it.
  const hoop = donut.getByRole("group", { name: es.widgets.donut.label });
  await expect(hoop.getByRole("button")).toHaveCount(3);
  const center = hoop.getByRole("button", { name: /^Centro, 48\.000, 36,0\s%$/ });
  // A hand that chooses one is not framed. Going on with the keyboard, it is: with the shape of the part
  // and over the rest, and not by the browser.
  const frame = donut.locator('[data-outline="focus"]');
  const { width, height } = (await hoop.boundingBox()) ?? { width: 0, height: 0 };
  await hoop.click({ position: { x: width * 0.84, y: height * 0.3 } });
  await expect(center).toHaveAttribute("aria-current", "true");
  await expect(center).toBeFocused();
  await expect(frame).toBeHidden();
  await page.keyboard.press("Space");
  await expect(donut.getByText("Ventas", { exact: true })).toBeVisible();
  await expect(frame).toBeVisible();
  await expect(center).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Enter");
  await expect(center).toHaveAttribute("aria-current", "true");
  await expect(donut.getByText("Ventas", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("donut-keyboard.png") });
  await page.keyboard.press("Enter");
  await expect(donut.getByText("Ventas", { exact: true })).toBeVisible();

  const treemap = chart("Areas");
  panel = await configure("Areas", "Árbol de rectángulos");
  await unfold("Rectángulos");
  const tiles = treemap.getByRole("group", { name: es.widgets.treemap.label });
  await expect(tiles).toBeVisible();
  await expect(tiles).not.toContainText("%");
  // What each one says is a list: the value goes out and its share comes in.
  await panel.getByRole("button", { name: "La cifra", exact: true }).click();
  const said = panel.getByRole("group", { name: "Cifra de cada uno", exact: true });
  await said
    .getByRole("combobox", { name: "Qué dice" })
    .selectOption({ label: "Su parte del total" });
  await expect(tiles).toContainText("%");
  await page.screenshot({ path: test.info().outputPath("treemap.png") });

  const heatmap = chart("Crossing");
  panel = await configure("Crossing", "Mapa de calor");
  await unfold("Cifras de arriba");
  // One made before keeps what it said: no figures, no summary and no totals.
  const crossing = heatmap.getByRole("table");
  await expect(crossing).toBeVisible();
  await expect(heatmap.getByText("Más alto", { exact: true })).toHaveCount(0);
  await expect(crossing.getByText("Total", { exact: true })).toHaveCount(0);
  // What is said above is chosen one by one, with its name and in its order. One is open at a time.
  const figure = panel.getByRole("group", { name: "Cifra de arriba", exact: true });
  const add = panel.getByRole("button", { name: "Agregar cifra", exact: true });
  const says = (what: string) =>
    figure.getByRole("combobox", { name: "Qué dice" }).selectOption({ label: what });
  await add.click();
  await expect(heatmap.getByText("Más alto", { exact: true })).toBeVisible();
  await add.click();
  await says("El más bajo");
  await expect(heatmap.getByText("Más bajo", { exact: true })).toBeVisible();
  await figure.getByRole("textbox", { name: "Nombre" }).fill("La peor");
  await expect(heatmap.getByText("Más bajo", { exact: true })).toHaveCount(0);
  const above = async () => (await heatmap.textContent())?.match(/Más alto|La peor/g);
  await expect.poll(above).toEqual(["Más alto", "La peor"]);
  await expect(figure.getByRole("button", { name: "Bajar", exact: true })).toBeDisabled();
  await figure.getByRole("button", { name: "Subir", exact: true }).click();
  await expect.poll(above).toEqual(["La peor", "Más alto"]);
  // It is still the one that is open, in its new place.
  await expect(figure.getByRole("textbox", { name: "Nombre" })).toHaveValue("La peor");
  await expect(figure.getByRole("button", { name: "Subir", exact: true })).toBeDisabled();
  await unfold("Totales y promedios");
  await panel
    .getByRole("combobox", { name: "Total o promedio por" })
    .selectOption({ label: "Filas y columnas" });
  await expect(crossing.getByText("Total", { exact: true }).first()).toBeVisible();
  await panel.getByRole("textbox", { name: "Nombre", exact: true }).last().fill("Todo");
  await expect(crossing.getByText("Todo", { exact: true }).first()).toBeVisible();
  await expect(crossing.getByText("Total", { exact: true })).toHaveCount(0);
  await unfold("Color");
  // What is painted brings its own controls, and takes away those that would do nothing.
  await expect(panel.getByRole("textbox", { name: "El valor" })).toHaveCount(0);
  await panel
    .getByRole("combobox", { name: "Qué se pinta" })
    .selectOption({ label: "Solo lo que pasa un valor" });
  await panel.getByRole("textbox", { name: "El valor" }).fill("15000");
  await add.click();
  await says("Cuántas pasan el valor");
  await expect(heatmap.getByText("Bajo 15.000", { exact: true })).toBeVisible();
  const cells = () =>
    heatmap
      .locator("[data-heat-cell]")
      .evaluateAll((all) => all.map((one) => one.getAttribute("fill")).join());
  const before = await cells();
  await panel
    .getByRole("group", { name: "Color", exact: true })
    .getByRole("button", { name: "Color 3 del tema", exact: true })
    .click();
  await expect.poll(cells).not.toBe(before);
  await unfold("Filas y columnas");
  await panel.getByRole("textbox", { name: "Filas a la vista" }).fill("5");
  await expect(heatmap.getByText(/filas/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("heatmap.png") });

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(chart("Share").getByText("Ventas", { exact: true })).toBeVisible();
  await expect(chart("Share").getByRole("list")).toHaveCount(0);
  panel = await configure("Crossing", "Mapa de calor");
  for (const section of ["Cifras de arriba", "Color", "Filas y columnas"]) await unfold(section);
  await expect(panel.getByRole("textbox", { name: "Filas a la vista" })).toHaveValue("5");
  await expect(panel.getByRole("textbox", { name: "El valor" })).toHaveValue("15000");
  await expect(panel.getByRole("button", { name: "Cuántas pasan el valor" })).toBeVisible();
  await panel.getByRole("button", { name: /^La peor/ }).click();
  await figure.getByRole("button", { name: "Quitar", exact: true }).click();
  await expect(chart("Crossing").getByText("La peor", { exact: true })).toHaveCount(0);
  await expect(chart("Crossing").getByText("Bajo 15.000", { exact: true })).toBeVisible();
});

test("the average of each row and column is asked for from the panel, and comes from the data", async ({
  page,
}) => {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "usual", [
    widget("heatmap", "heatmap", "Usual", 0, {
      shape: {
        groupBy: ["region", "dia"],
        measures: [{ name: "venta", agg: "avg", field: "venta" }],
      },
      slots: { x: ["region"], y: ["dia"], value: ["venta"] },
    }),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const preview = page.getByRole("region", { name: editor.previewLabel });
  const map = preview.getByRole("region", { name: "Usual", exact: true }).getByRole("table");
  await expect(map).toBeVisible();
  await expect(map.getByText("Promedio", { exact: true })).toHaveCount(0);

  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Usual") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = chartLook(page, "Mapa de calor");
  await panel.getByRole("button", { name: "Totales y promedios", exact: true }).click();
  await panel
    .getByRole("combobox", { name: "Total o promedio por" })
    .selectOption({ label: "Filas y columnas" });
  // One heads the last column and another the last row.
  await expect(map.getByText("Promedio", { exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(map.getByText("Promedio", { exact: true })).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath("averages.png") });
});

test("a map of averages made before is moved, keeps what it says and can be published", async ({
  page,
}) => {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "moved", [
    widget("heatmap", "heatmap", "Usual", 0, {
      shape: {
        groupBy: ["region", "dia"],
        measures: [{ name: "venta", agg: "avg", field: "venta" }],
      },
      slots: { x: ["region"], y: ["dia"], value: ["venta"] },
    }),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const preview = page.getByRole("region", { name: editor.previewLabel });
  const map = preview.getByRole("region", { name: "Usual", exact: true }).getByRole("table");
  await expect(map).toBeVisible();
  const said = await map.innerText();

  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Usual") })
    .press("Enter");
  const resize = page.getByRole("button", {
    name: es.pages.arrange.resize.replace("{name}", "Usual"),
  });
  await resize.press("ArrowRight");
  await expect(page.getByText(editor.unsaved, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  // With something to fix it could not be published.
  const publish = page.getByRole("button", { name: editor.publish, exact: true });
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(page.getByText(editor.published)).toBeVisible();
  await page.reload();
  await expect(map).toBeVisible();
  expect(await map.innerText()).toBe(said);
});
