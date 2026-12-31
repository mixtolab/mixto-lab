/**
 * The donut, the treemap and the heatmap are configured on the page (ADR 0354): what is chosen is
 * seen at once, it stays when it is saved, and nothing is written in code.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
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
    const panel = page.getByRole("region", { name: t.label.replace("{name}", type) });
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
  await panel.getByRole("button", { name: "Apariencia", exact: true }).click();
  await panel.getByRole("textbox", { name: "Texto bajo el total" }).fill("Ventas");
  await expect(donut.getByText("Ventas", { exact: true })).toBeVisible();
  // Emptied, it says «Total» again.
  await panel.getByRole("textbox", { name: "Texto bajo el total" }).fill("");
  await expect(donut.getByText("Total", { exact: true })).toBeVisible();
  await panel.getByRole("textbox", { name: "Texto bajo el total" }).fill("Ventas");
  // Without a hole there is no middle to configure.
  await panel.getByRole("button", { name: "Entera", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "Texto bajo el total" })).toHaveCount(0);
  await expect(donut.getByText("Ventas", { exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Dona", exact: true }).click();
  await expect(donut.getByText("Ventas", { exact: true })).toBeVisible();
  await expect(donut.getByRole("list")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("donut.png") });
  await panel.getByLabel("Lista de partes", { exact: true }).click();
  await expect(donut.getByRole("list")).toHaveCount(0);

  const treemap = chart("Areas");
  panel = await configure("Areas", "Árbol de rectángulos");
  await panel.getByRole("button", { name: "Apariencia", exact: true }).click();
  await panel.getByRole("combobox", { name: "Qué dice cada rectángulo" }).selectOption("share");
  await expect(treemap.locator("canvas").first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("treemap.png") });

  const heatmap = chart("Crossing");
  panel = await configure("Crossing", "Mapa de calor");
  await panel.getByRole("button", { name: "Apariencia", exact: true }).click();
  await panel.getByLabel("Valor en cada celda", { exact: true }).click();
  await panel.getByRole("textbox", { name: "Filas a la vista" }).fill("5");
  await expect(heatmap.getByText(/7 filas|filas/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("heatmap.png") });

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(chart("Share").getByText("Ventas", { exact: true })).toBeVisible();
  await expect(chart("Share").getByRole("list")).toHaveCount(0);
  panel = await configure("Crossing", "Mapa de calor");
  await panel.getByRole("button", { name: "Apariencia", exact: true }).click();
  await expect(panel.getByRole("textbox", { name: "Filas a la vista" })).toHaveValue("5");
  await expect(panel.getByLabel("Valor en cada celda", { exact: true })).toBeChecked();
});
