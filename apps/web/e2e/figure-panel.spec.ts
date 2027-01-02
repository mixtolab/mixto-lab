/**
 * The goal gauge, the 100 % bars and the scatter are configured on the page (ADR 0362): what is
 * chosen is seen at once, it stays when it is saved, and nothing is written in code.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { openTool } from "./page-editor";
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
const sum = (field: string) => ({ name: field, agg: "sum", field });

async function open(page: Page) {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "figures", [
    widget("gauge", "goal-gauge", "Progress", 0, {
      shape: { measures: [sum("venta")] },
      slots: { value: ["venta"] },
    }),
    widget("shares", "percent-bars", "Shares", 4, {
      shape: { groupBy: ["region"], measures: [sum("venta"), sum("costo")] },
      slots: { category: ["region"], values: ["venta", "costo"] },
    }),
    widget("points", "scatter", "Points", 8, {
      shape: { groupBy: ["dia"], measures: [sum("venta"), sum("costo")] },
      slots: { x: ["venta"], y: ["costo"], label: ["dia"] },
    }),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const preview = page.getByRole("region", { name: editor.previewLabel });
  const configure = async (title: string, type: string) => {
    await page
      .getByRole("button", { name: es.viewer.configure.replace("{name}", title) })
      .press("Enter");
    await openTool(page, es.pages.strip.look);
    const panel = page.getByRole("region", { name: t.label.replace("{name}", type) });
    await expect(panel).toBeVisible();
    return panel;
  };
  const chart = (title: string) => preview.getByRole("region", { name: title, exact: true });
  return { configure, chart };
}

test("a goal, the shares and the quadrants are configured on the page", async ({ page }) => {
  const { configure, chart } = await open(page);

  const gauge = chart("Progress");
  await expect(gauge.locator("meter")).toHaveCount(0);
  let panel = await configure("Progress", "Avance de la meta");
  await panel.getByRole("button", { name: "Meta", exact: true }).click();
  await panel.getByRole("textbox", { name: "Escrita a mano", exact: true }).fill("500000");
  await expect(gauge.locator("meter")).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("gauge.png") });

  const shares = chart("Shares");
  const names = shares.getByRole("group", { name: es.widgets.percentBars.parts });
  await expect(names).toBeVisible();
  panel = await configure("Shares", "Barras al 100 %");
  await panel.getByRole("button", { name: "Barras", exact: true }).click();
  await panel.getByRole("combobox", { name: "Sentido" }).selectOption({ label: "De pie" });
  await page.screenshot({ path: test.info().outputPath("shares.png") });
  await panel.getByLabel("Nombres de las partes", { exact: true }).click();
  await expect(names).toHaveCount(0);

  const points = chart("Points");
  panel = await configure("Points", "Dispersión");
  const usual = panel.getByRole("button", { name: "Lo normal", exact: true });
  if ((await usual.getAttribute("aria-expanded")) === "false") await usual.click();
  await panel.getByRole("textbox", { name: "Nombre arriba a la derecha" }).fill("Estrellas");
  await expect(points.getByText(/Estrellas/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("scatter.png") });

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(chart("Progress").locator("meter")).toHaveCount(1);
  await expect(names).toHaveCount(0);
  await expect(chart("Points").getByText(/Estrellas/)).toBeVisible();
});
